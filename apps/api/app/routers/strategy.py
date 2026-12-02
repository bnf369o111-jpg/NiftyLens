"""Quant calculators and the Strategy Builder API.

Units on the wire follow the option chain: IVs, rates and yields are in percent
(13.2 = 13.2%), premiums in ₹ per unit, P&L and net Greeks in ₹ for the whole
position (lots x lot size). Unlimited profit/loss is sent as null plus a flag because
JSON has no infinity.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from typing import Annotated, Literal

import numpy as np
from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field, model_validator

from app.config import get_settings
from app.core.entitlements import Feature, Tier, has_feature, limits_for
from app.core.security import OptionalUser, pro_required_error
from app.market import calendar as cal
from app.market.instruments import get_instrument
from app.market.models import OptionChain
from app.market.provider import MarketDataError, MarketDataProvider
from app.quant import bsm, heatmap, payoff
from app.quant.iv import implied_vol
from app.quant.strategies import TEMPLATES, Template, resolve

router = APIRouter(prefix="/api/v1", tags=["strategy"])

OptionType = Literal["CE", "PE"]
Side = Literal["BUY", "SELL"]
Pct = Annotated[float, Field(ge=0, le=100)]


def _r(override_pct: float | None) -> float:
    return get_settings().risk_free_rate if override_pct is None else override_pct / 100.0


# =========================================================================== calculators


class BsmIn(BaseModel):
    option_type: OptionType
    spot: float = Field(gt=0)
    strike: float = Field(gt=0)
    days_to_expiry: float = Field(ge=0, description="Calendar days (fractional allowed)")
    iv: float = Field(ge=0, le=1000, description="Annualised IV, percent")
    risk_free_rate: Pct | None = None
    dividend_yield: Pct = 0.0


class BsmOut(BaseModel):
    price: float
    delta: float
    gamma: float
    theta: float
    vega: float
    rho: float


class IvIn(BaseModel):
    option_type: OptionType
    spot: float = Field(gt=0)
    strike: float = Field(gt=0)
    days_to_expiry: float = Field(gt=0)
    price: float = Field(gt=0, description="Market premium (LTP) per unit")
    risk_free_rate: Pct | None = None
    dividend_yield: Pct = 0.0


class IvOut(BaseModel):
    iv: float | None  # percent; null when the premium is outside no-arbitrage bounds


def _cols(items, *names):
    return [np.array([getattr(i, n) for i in items], dtype=float) for n in names]


@router.post("/quant/bsm", response_model=list[BsmOut])
async def bsm_calc(options: Annotated[list[BsmIn], Field(min_length=1, max_length=2000)]):
    """Batch BSM premium and Greeks (theta ₹/day, vega and rho ₹ per 1 point)."""
    s, k, d, v, q = _cols(options, "spot", "strike", "days_to_expiry", "iv", "dividend_yield")
    r = np.array([_r(o.risk_free_rate) for o in options])
    call = np.array([o.option_type == "CE" for o in options])
    t, v, q = d / 365.0, v / 100.0, q / 100.0
    px = bsm.price(s, k, t, r, v, call, q)
    g = bsm.greeks(s, k, t, r, v, call, q)
    return [BsmOut(price=float(px[i]), **{n: float(g[n][i]) for n in g}) for i in range(len(options))]


@router.post("/quant/iv", response_model=list[IvOut])
async def iv_calc(options: Annotated[list[IvIn], Field(min_length=1, max_length=2000)]):
    """Batch implied volatility from premiums (Newton-Raphson with Brent fallback)."""
    s, k, d, p, q = _cols(options, "spot", "strike", "days_to_expiry", "price", "dividend_yield")
    r = np.array([_r(o.risk_free_rate) for o in options])
    call = np.array([o.option_type == "CE" for o in options])
    out = implied_vol(p, s, k, d / 365.0, r, call, q / 100.0)
    return [IvOut(iv=None if math.isnan(x) else float(x) * 100) for x in out]


# =========================================================================== templates


class TemplateOut(BaseModel):
    id: Template
    name: str
    view: str
    leg_count: int
    needs_two_expiries: bool


@router.get("/strategy/templates", response_model=list[TemplateOut])
async def templates():
    return [TemplateOut(id=t.id, name=t.name, view=t.view, leg_count=t.leg_count,
                        needs_two_expiries=t.needs_two_expiries) for t in TEMPLATES.values()]


class LegIn(BaseModel):
    option_type: OptionType
    strike: float = Field(gt=0)
    expiry: date
    side: Side
    lots: int = Field(ge=1, le=1000)
    entry_price: float | None = Field(None, ge=0, description="Per unit; defaults to LTP")
    iv: float | None = Field(None, gt=0, le=1000, description="Percent; defaults to market IV")


class TemplateIn(BaseModel):
    symbol: str
    template: Template
    expiry: date | None = Field(None, description="Defaults to the nearest expiry")
    far_expiry: date | None = Field(None, description="Calendars only; defaults to the next one")
    lots: int = Field(1, ge=1, le=1000)


class TemplateLegsOut(BaseModel):
    symbol: str
    template: Template
    spot: float
    lot_size: int
    legs: list[LegIn]


def _provider(request: Request) -> MarketDataProvider:
    return request.app.state.market


def _chain(market: MarketDataProvider, symbol: str, expiry: date | None) -> OptionChain:
    try:
        return market.option_chain(symbol, expiry, None)
    except MarketDataError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.post("/strategy/template", response_model=TemplateLegsOut)
async def build_template(body: TemplateIn, request: Request):
    """Resolve a template onto the live strike ladder, priced at LTP."""
    market = _provider(request)
    near = _chain(market, body.symbol, body.expiry)
    info = TEMPLATES[body.template]
    far = None
    if info.needs_two_expiries:
        later = [e for e in near.expiries if e > near.expiry]
        far_exp = body.far_expiry or (later[0] if later else None)
        if far_exp is None or far_exp <= near.expiry:
            raise HTTPException(422,
                                detail="A calendar needs a far expiry after the near one")
        far = _chain(market, body.symbol, far_exp)

    legs = []
    for rl in resolve(body.template, [r.strike for r in near.rows], near.spot, body.lots):
        ch = far if rl.far else near
        row = next((r for r in ch.rows if r.strike == rl.strike), None)
        if row is None:  # far expiry may list a slightly different ladder
            row = min(ch.rows, key=lambda r: abs(r.strike - rl.strike))
        quote = row.ce if rl.is_call else row.pe
        legs.append(LegIn(option_type="CE" if rl.is_call else "PE", strike=row.strike,
                          expiry=ch.expiry, side="BUY" if rl.side > 0 else "SELL", lots=rl.lots,
                          entry_price=quote.ltp, iv=quote.iv or None))
    return TemplateLegsOut(symbol=near.symbol, template=body.template, spot=near.spot,
                           lot_size=near.lot_size, legs=legs)


# =========================================================================== analyze


class WhatIf(BaseModel):
    """Pro: What-If sliders. All zero/empty means 'now, at the current spot and IV'."""

    spot_change_pct: float = Field(0.0, ge=-50, le=50)
    days_forward: float | None = Field(None, ge=0, description="Days from now to the target date")
    target_datetime: datetime | None = Field(None, description="Alternative to days_forward")
    iv_shift: float = Field(0.0, ge=-50, le=100, description="Vol points added to every leg's IV")

    @model_validator(mode="after")
    def _one_date(self):
        if self.days_forward is not None and self.target_datetime is not None:
            raise ValueError("send days_forward or target_datetime, not both")
        return self

    @property
    def is_default(self) -> bool:
        return (self.spot_change_pct == 0 and self.iv_shift == 0 and not self.days_forward
                and self.target_datetime is None)


class AnalyzeIn(BaseModel):
    symbol: str
    legs: list[LegIn] = Field(min_length=1, max_length=50)
    what_if: WhatIf = Field(default_factory=WhatIf)
    risk_free_rate: Pct | None = Field(None, description="Percent; defaults to the server setting")
    points: int = Field(241, ge=21, le=2001, description="Approximate chart resolution")


class GreeksOut(BaseModel):
    delta: float
    gamma: float
    theta: float
    vega: float
    rho: float


class LegOut(LegIn):
    lot_size: int
    quantity: int  # signed units
    entry_price: float
    ltp: float
    iv: float
    days_to_expiry: float
    theoretical_price: float  # at the target scenario
    pnl: float  # ₹ at the target scenario
    greeks: GreeksOut  # ₹, position-weighted


class Metrics(BaseModel):
    max_profit: float | None
    max_profit_unlimited: bool
    max_loss: float | None
    max_loss_unlimited: bool
    extremes_exact: bool
    breakevens: list[float]
    reward_to_risk: float | None
    pop: float  # percent
    net_premium: float  # ₹; positive debit, negative credit
    premium_type: Literal["DEBIT", "CREDIT"]
    pnl_at_target: float


class Payoff(BaseModel):
    spots: list[float]
    expiry: list[float]
    target: list[float]


class Scenario(BaseModel):
    spot: float
    datetime: datetime
    days_forward: float
    iv_shift: float


class StrategyAccess(BaseModel):
    tier: str
    max_legs: int | None
    what_if: bool


class AnalyzeOut(BaseModel):
    symbol: str
    spot: float
    futures: float
    lot_size: int
    risk_free_rate: float
    dividend_yield: float
    expiry: date  # nearest leg expiry: the "at expiry" curve is drawn here
    days_to_expiry: float
    pop_iv: float  # percent, ATM IV of the nearest expiry (before iv_shift)
    target: Scenario
    metrics: Metrics
    net_greeks: GreeksOut
    legs: list[LegOut]
    payoff: Payoff
    access: StrategyAccess


def _atm_iv(chain: OptionChain) -> float:
    row = min(chain.rows, key=lambda r: abs(r.strike - chain.spot))
    ivs = [x for x in (row.ce.iv, row.pe.iv) if x and x > 0]
    return float(np.mean(ivs)) / 100.0 if ivs else 0.0


def _gate(body: AnalyzeIn, tier: Tier) -> None:
    max_legs = limits_for(tier).max_strategy_legs
    if max_legs is not None and len(body.legs) > max_legs:
        raise pro_required_error(Feature.UNLIMITED_LEGS)
    if not body.what_if.is_default and not has_feature(tier, Feature.WHAT_IF_SLIDERS):
        raise pro_required_error(Feature.WHAT_IF_SLIDERS)


def _fin(x: float) -> float | None:
    return round(x, 2) if math.isfinite(x) else None


PricedLeg = tuple[LegIn, float, float, float, float, int]  # leg, ltp, sigma, entry, t, lot


def _price_legs(market: MarketDataProvider, symbol: str, legs_in: list[LegIn], now: datetime,
                r: float, q: float, *, rate_overridden: bool,
                ) -> tuple[OptionChain, list[payoff.Leg], list[PricedLeg]]:
    """Value request legs off the live chain: entry defaults to LTP, IV to the chain's IV
    (re-solved from LTP when the caller overrides the rate). Returns the nearest-expiry chain."""
    chains: dict[date, OptionChain] = {}
    for lg in legs_in:
        if lg.expiry not in chains:
            chains[lg.expiry] = _chain(market, symbol, lg.expiry)
    near = chains[min(chains)]
    spot = near.spot

    legs: list[payoff.Leg] = []
    rows_out = []
    for lg in legs_in:
        ch = chains[lg.expiry]
        row = next((x for x in ch.rows if abs(x.strike - lg.strike) < 1e-6), None)
        if row is None:
            raise HTTPException(422,
                                detail=f"{symbol} {lg.expiry} has no {lg.strike:g} strike")
        quote = row.ce if lg.option_type == "CE" else row.pe
        call = lg.option_type == "CE"
        t = cal.year_fraction(lg.expiry, now)
        if lg.iv is not None:
            sigma = lg.iv / 100.0
        elif not rate_overridden and quote.iv > 0:
            sigma = quote.iv / 100.0
        else:  # re-derive from LTP when the rate differs from the one the chain used
            sigma = float(implied_vol(quote.ltp, spot, lg.strike, t, r, call, q))
            if math.isnan(sigma):
                sigma = quote.iv / 100.0
        entry = quote.ltp if lg.entry_price is None else lg.entry_price
        legs.append(payoff.Leg(call, lg.strike, 1 if lg.side == "BUY" else -1, lg.lots,
                               ch.lot_size, entry, sigma, t))
        rows_out.append((lg, quote.ltp, sigma, entry, t, ch.lot_size))
    return near, legs, rows_out


@router.post("/strategy/analyze", response_model=AnalyzeOut)
async def analyze_strategy(body: AnalyzeIn, request: Request, user: OptionalUser):
    """Payoff, metrics and Greeks for a multi-leg strategy, valued off the live chain.

    Free plan: up to 2 legs and no What-If (403 PRO_REQUIRED otherwise)."""
    tier = user.effective_tier if user else Tier.FREE
    _gate(body, tier)

    market = _provider(request)
    now = cal.now_ist()
    r = _r(body.risk_free_rate)
    inst = get_instrument(body.symbol)
    q = inst.dividend_yield if inst else 0.0

    near, legs, rows_out = _price_legs(market, body.symbol, body.legs, now, r, q,
                                       rate_overridden=body.risk_free_rate is not None)
    spot = near.spot

    wi = body.what_if
    if wi.target_datetime is not None:
        target_dt = wi.target_datetime
        if target_dt.tzinfo is None:
            target_dt = target_dt.replace(tzinfo=cal.IST)
        elapsed = (target_dt - now).total_seconds() / (365.0 * 86400)
    else:
        elapsed = (wi.days_forward or 0.0) / 365.0
    pop_iv = _atm_iv(near) or None
    res = payoff.analyze(legs, spot, r, q, elapsed=elapsed,
                         target_spot=spot * (1 + wi.spot_change_pct / 100.0),
                         iv_shift=wi.iv_shift / 100.0, pop_sigma=pop_iv, points=body.points)

    legs_out = []
    for (lg, ltp, sigma, entry, t, lot), leg, val in zip(rows_out, legs, res.legs, strict=True):
        legs_out.append(LegOut(
            **lg.model_dump(exclude={"entry_price", "iv"}), lot_size=lot, quantity=leg.qty,
            entry_price=entry, ltp=ltp, iv=round(sigma * 100, 2),
            days_to_expiry=round(t * 365, 4), theoretical_price=round(val.theoretical_price, 2),
            pnl=round(val.pnl, 2),
            greeks=GreeksOut(delta=val.delta, gamma=val.gamma, theta=val.theta, vega=val.vega,
                             rho=val.rho)))

    return AnalyzeOut(
        symbol=near.symbol, spot=spot, futures=near.futures, lot_size=near.lot_size,
        risk_free_rate=r * 100, dividend_yield=q * 100, expiry=near.expiry,
        days_to_expiry=round(res.expiry_t * 365, 4),
        pop_iv=round((pop_iv or 0.0) * 100, 2),
        target=Scenario(spot=round(res.target_spot, 2),
                        datetime=now + timedelta(days=res.elapsed * 365),
                        days_forward=round(res.elapsed * 365, 4), iv_shift=wi.iv_shift),
        metrics=Metrics(
            max_profit=_fin(res.max_profit), max_profit_unlimited=math.isinf(res.max_profit),
            max_loss=_fin(res.max_loss), max_loss_unlimited=math.isinf(res.max_loss),
            extremes_exact=res.extremes_exact, breakevens=[round(b, 2) for b in res.breakevens],
            reward_to_risk=None if res.reward_to_risk is None else round(res.reward_to_risk, 4),
            pop=round(res.pop * 100, 2), net_premium=round(res.net_premium, 2),
            premium_type="DEBIT" if res.net_premium >= 0 else "CREDIT",
            pnl_at_target=round(res.pnl_at_target, 2)),
        net_greeks=GreeksOut(**vars(res.net_greeks)),
        legs=legs_out,
        payoff=Payoff(spots=np.round(res.spots, 2).tolist(),
                      expiry=np.round(res.expiry_pnl, 2).tolist(),
                      target=np.round(res.target_pnl, 2).tolist()),
        access=StrategyAccess(tier=tier.value, max_legs=limits_for(tier).max_strategy_legs,
                              what_if=has_feature(tier, Feature.WHAT_IF_SLIDERS)),
    )


# =========================================================================== P&L heatmap


class HeatmapIn(BaseModel):
    """Pro: spot x DTE P&L matrix. `adjustment_legs` turns on Trade Repair (before vs after)."""

    symbol: str
    legs: list[LegIn] = Field(min_length=1, max_length=50)
    adjustment_legs: list[LegIn] = Field(default_factory=list, max_length=20)
    spot_range_pct: float = Field(5.0, gt=0, le=30, description="Rows span -x%..+x% of spot")
    spot_steps: int = Field(21, ge=3, le=81, description="Odd, so 0% is a row")
    max_columns: int = Field(15, ge=2, le=60, description="DTE columns, now..expiry")
    iv_shift: float = Field(0.0, ge=-50, le=100, description="Vol points added to every leg")
    risk_free_rate: Pct | None = None

    @model_validator(mode="after")
    def _odd(self):
        if self.spot_steps % 2 == 0:
            raise ValueError("spot_steps must be odd so the grid has a 0% row")
        return self


class HeatmapGrid(BaseModel):
    pnl: list[list[float]]  # [row = spot][col = DTE], ₹
    min: float
    max: float


class HeatmapOut(BaseModel):
    symbol: str
    spot: float
    lot_size: int
    risk_free_rate: float
    iv_shift: float
    expiry: date  # nearest expiry: the last column
    spot_pcts: list[float]  # Y axis, ascending
    spots: list[float]
    days_to_expiry: list[float]  # X axis, now..0
    dates: list[date]  # calendar date of each column (IST)
    grid: HeatmapGrid
    adjusted: HeatmapGrid | None = None  # Trade Repair: position after the adjustment
    improvement: HeatmapGrid | None = None  # adjusted - current


def _grid(m: np.ndarray) -> HeatmapGrid:
    return HeatmapGrid(pnl=np.round(m, 2).tolist(), min=round(float(m.min()), 2),
                       max=round(float(m.max()), 2))


@router.post("/strategy/heatmap", response_model=HeatmapOut)
async def pnl_heatmap(body: HeatmapIn, request: Request, user: OptionalUser):
    """BSM P&L heatmap (Pro, part of the What-If simulator): spot -x%..+x% vs days to expiry,
    exact ₹ P&L per cell, with an optional IV shift and Trade Repair comparison."""
    tier = user.effective_tier if user else Tier.FREE
    if not has_feature(tier, Feature.WHAT_IF_SLIDERS):
        raise pro_required_error(Feature.WHAT_IF_SLIDERS)

    market = _provider(request)
    now = cal.now_ist()
    r = _r(body.risk_free_rate)
    inst = get_instrument(body.symbol)
    q = inst.dividend_yield if inst else 0.0
    overridden = body.risk_free_rate is not None
    near, legs, _ = _price_legs(market, body.symbol, body.legs, now, r, q,
                                rate_overridden=overridden)
    opts = {"spot_range_pct": body.spot_range_pct, "spot_steps": body.spot_steps,
                "max_columns": body.max_columns, "iv_shift": body.iv_shift / 100.0}
    try:
        if body.adjustment_legs:
            _, adj, _ = _price_legs(market, body.symbol, body.adjustment_legs, now, r, q,
                                    rate_overridden=overridden)
            rep = heatmap.trade_repair(legs, adj, near.spot, r, q, **opts)
            hm, adjusted, improvement = rep.before, _grid(rep.after.pnl), _grid(rep.improvement)
        else:
            hm = heatmap.pnl_heatmap(legs, near.spot, r, q, **opts)
            adjusted = improvement = None
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from None

    dates = [(now + timedelta(days=float(d))).date() for d in hm.days_forward]
    return HeatmapOut(
        symbol=near.symbol, spot=near.spot, lot_size=near.lot_size, risk_free_rate=r * 100,
        iv_shift=body.iv_shift, expiry=dates[-1],
        spot_pcts=np.round(hm.spot_pcts, 4).tolist(), spots=np.round(hm.spots, 2).tolist(),
        days_to_expiry=np.round(hm.days_to_expiry, 3).tolist(), dates=dates,
        grid=_grid(hm.pnl), adjusted=adjusted, improvement=improvement)
