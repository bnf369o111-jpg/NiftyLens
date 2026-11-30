"""Multi-leg strategy analytics: payoff curves, max profit/loss, breakevens, POP, net Greeks.

Everything is in ₹ for the whole position (per-unit value x lots x lot size), so a
NIFTY leg of 2 lots at lot size 65 is 130 units.

Time model
  * Each leg carries `t`, its time to expiry in years *from now*.
  * "Expiry" means the nearest leg expiry. Legs expiring then settle at intrinsic;
    any later legs (calendar/diagonal spreads) are valued with BSM at their remaining
    time, which is how Indian analytics tools draw calendar payoffs.
  * The target-date (T+0) curve values every leg with BSM after `elapsed` years, with
    each leg's IV shifted by `iv_shift` (absolute, 0.02 = +2 vol points).

Probability of Profit
  POP is the probability that the expiry P&L is > 0 under a lognormal distribution of
  the underlying at the nearest expiry, with risk-neutral drift (r - q) and a single
  volatility `pop_sigma` (the API passes the ATM IV of that expiry). It is computed
  exactly from the breakevens, not by sampling.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field

import numpy as np
from numpy.typing import NDArray
from scipy.optimize import brentq, minimize_scalar
from scipy.special import ndtr

from app.quant import bsm

_SAME_EXPIRY_TOL = 1e-9  # years


@dataclass(frozen=True)
class Leg:
    is_call: bool
    strike: float
    side: int  # +1 buy, -1 sell
    lots: int
    lot_size: int
    entry_price: float  # premium per unit paid/received when the leg was opened
    iv: float  # current annualised IV (decimal) used to value the leg before expiry
    t: float  # years to this leg's expiry from now

    def __post_init__(self) -> None:
        if self.side not in (1, -1):
            raise ValueError("side must be +1 (buy) or -1 (sell)")
        if self.lots <= 0 or self.lot_size <= 0:
            raise ValueError("lots and lot_size must be positive")
        if self.strike <= 0:
            raise ValueError("strike must be positive")

    @property
    def qty(self) -> int:
        """Signed number of units (+ long, - short)."""
        return self.side * self.lots * self.lot_size


@dataclass
class NetGreeks:
    delta: float  # ₹ P&L per ₹1 move in the underlying (equivalently, units of underlying)
    gamma: float  # change in delta per ₹1 move
    theta: float  # ₹ per calendar day
    vega: float  # ₹ per 1 vol point
    rho: float  # ₹ per 1 rate point


@dataclass
class LegValuation:
    theoretical_price: float  # per unit at the target scenario
    pnl: float  # ₹ for the whole leg at the target scenario
    delta: float
    gamma: float
    theta: float
    vega: float
    rho: float


@dataclass
class StrategyAnalysis:
    spots: NDArray  # chart x-axis
    expiry_pnl: NDArray  # ₹ at the nearest expiry
    target_pnl: NDArray  # ₹ at the target date (T+0 when elapsed = 0)
    max_profit: float  # math.inf when unlimited
    max_loss: float  # negative; -math.inf when unlimited
    breakevens: list[float]
    extremes_exact: bool  # False for multi-expiry strategies (see _extremes)
    reward_to_risk: float | None  # max_profit / |max_loss|; None if either is unlimited
    pop: float  # 0..1
    net_premium: float  # ₹; > 0 is a net debit paid, < 0 a net credit received
    net_greeks: NetGreeks  # at the target spot and date
    target_spot: float
    pnl_at_target: float  # ₹ at the target spot and date
    expiry_t: float  # years from now to the nearest expiry
    elapsed: float  # years from now to the target date
    legs: list[LegValuation] = field(default_factory=list)


# --------------------------------------------------------------------------- valuation

def _arrays(legs: list[Leg]):
    return (
        np.array([lg.is_call for lg in legs], dtype=bool),
        np.array([lg.strike for lg in legs], dtype=float),
        np.array([lg.qty for lg in legs], dtype=float),
        np.array([lg.entry_price for lg in legs], dtype=float),
        np.array([lg.iv for lg in legs], dtype=float),
        np.array([lg.t for lg in legs], dtype=float),
    )


def position_pnl(legs: list[Leg], spots: NDArray | float, elapsed: float, r: float,
                 q: float = 0.0, iv_shift: float = 0.0) -> NDArray:
    """Total ₹ P&L at each spot after `elapsed` years (legs past expiry are at intrinsic)."""
    is_call, k, qty, entry, iv, t = _arrays(legs)
    s = np.atleast_1d(np.asarray(spots, dtype=float))[:, None]  # (n, 1) against (legs,)
    t_rem = np.maximum(t - elapsed, 0.0)
    sigma = np.maximum(iv + iv_shift, 0.0)
    value = bsm.price(s, k, t_rem, r, sigma, is_call, q)
    return ((value - entry) * qty).sum(axis=1)


def net_greeks(legs: list[Leg], spot: float, elapsed: float, r: float, q: float = 0.0,
               iv_shift: float = 0.0) -> tuple[NetGreeks, list[LegValuation]]:
    is_call, k, qty, entry, iv, t = _arrays(legs)
    t_rem = np.maximum(t - elapsed, 0.0)
    sigma = np.maximum(iv + iv_shift, 0.0)
    px = bsm.price(spot, k, t_rem, r, sigma, is_call, q)
    g = bsm.greeks(spot, k, t_rem, r, sigma, is_call, q)
    per_leg = [
        LegValuation(
            theoretical_price=float(px[i]), pnl=float((px[i] - entry[i]) * qty[i]),
            **{name: float(g[name][i] * qty[i]) for name in ("delta", "gamma", "theta", "vega", "rho")},
        )
        for i in range(len(legs))
    ]
    total = NetGreeks(**{name: float((g[name] * qty).sum()) for name in g})
    return total, per_leg


# --------------------------------------------------------------------------- extremes

def _upside_slope(legs: list[Leg], at: float, q: float) -> float:
    """d(P&L)/dS as S -> infinity at time `at`: only calls contribute, each ~exp(-q*t_rem)."""
    return sum(lg.qty * math.exp(-q * max(lg.t - at, 0.0)) for lg in legs if lg.is_call)


def _extremes(legs: list[Leg], spot: float, expiry_t: float, r: float, q: float,
              iv_shift: float) -> tuple[float, float, bool]:
    """(max_profit, max_loss, exact) of the expiry P&L.

    Single expiry: exact over S in [0, inf). Multiple expiries (calendars): the far legs'
    BSM value carries small rate/dividend terms that, taken literally, make the P&L drift
    without bound at S -> 0 or S -> inf. Like other Indian analytics tools we report the
    extremes over a realistic range instead, S in [0.5 x lowest, 2 x highest] of spot and
    strikes, and flag them as approximate.
    """
    slope = _upside_slope(legs, expiry_t, q)
    strikes = sorted({lg.strike for lg in legs})
    single_expiry = all(abs(lg.t - expiry_t) < _SAME_EXPIRY_TOL for lg in legs)

    def f(s):
        return position_pnl(legs, s, expiry_t, r, q, iv_shift)

    if single_expiry:
        # Piecewise linear with kinks at the strikes: the extremes sit at S = 0, a strike,
        # or at infinity (decided by the upside slope).
        pts = np.array([0.0, *strikes])
        vals = f(pts)
        hi, lo = float(vals.max()), float(vals.min())
    else:
        # Calendars: smooth BSM value of the far legs. Dense grid, then a local refine.
        bottom, top = 0.5 * min(strikes[0], spot), 2.0 * max(strikes[-1], spot)
        pts = np.unique(np.concatenate([np.linspace(bottom, top, 4001), strikes]))
        vals = f(pts)
        hi = _refine(f, pts, vals, maximise=True)
        lo = _refine(f, pts, vals, maximise=False)
    # Unlimited only for a real naked exposure of at least half a unit. With one expiry the
    # slope is a whole number of units; with several, the exp(-q*t) carry residue is ignored.
    if slope >= 0.5:
        hi = math.inf
    elif slope <= -0.5:
        lo = -math.inf
    return hi, lo, single_expiry


def _refine(f, pts: NDArray, vals: NDArray, maximise: bool) -> float:
    i = int(np.argmax(vals) if maximise else np.argmin(vals))
    a, b = pts[max(i - 1, 0)], pts[min(i + 1, pts.size - 1)]
    best = float(vals[i])
    if b > a:
        sign = -1.0 if maximise else 1.0
        res = minimize_scalar(lambda x: sign * float(f(x)[0]), bounds=(a, b), method="bounded",
                              options={"xatol": 1e-6 * max(b, 1.0)})
        cand = sign * float(res.fun)
        best = max(best, cand) if maximise else min(best, cand)
    return best


# --------------------------------------------------------------------------- breakevens

def search_range(legs: list[Leg], spot: float, expiry_t: float) -> tuple[float, float]:
    """Spot range searched for extremes and breakevens: everything for a single expiry,
    [0.5 x lowest, 2 x highest] of spot and strikes for calendars (see _extremes)."""
    strikes = [lg.strike for lg in legs]
    if all(abs(lg.t - expiry_t) < _SAME_EXPIRY_TOL for lg in legs):
        return 0.0, 3.0 * max(*strikes, spot)
    return 0.5 * min(*strikes, spot), 2.0 * max(*strikes, spot)


def breakevens(legs: list[Leg], expiry_t: float, r: float, q: float = 0.0,
               iv_shift: float = 0.0, lower: float = 0.0,
               upper: float | None = None) -> list[float]:
    """Spots in [lower, upper] where the expiry P&L crosses zero, ascending.

    For a single expiry, past the highest strike the P&L is linear, so a crossing beyond
    3 x the highest strike cannot exist unless it is the last one; the default upper
    bound is wide enough for any realistic premium."""
    strikes = np.array(sorted({lg.strike for lg in legs}))
    upper = upper or 3.0 * strikes[-1]
    inside = strikes[(strikes >= lower) & (strikes <= upper)]
    pts = np.unique(np.concatenate([np.linspace(lower, upper, 12001), inside]))

    def f(s):
        return float(position_pnl(legs, s, expiry_t, r, q, iv_shift)[0])

    vals = position_pnl(legs, pts, expiry_t, r, q, iv_shift)
    scale = max(1.0, float(np.abs(vals).max()))
    tiny = 1e-9 * scale
    sign = np.where(vals > tiny, 1, np.where(vals < -tiny, -1, 0))
    roots: list[float] = []
    # Exact zeros on the grid, where the P&L actually changes sign through them.
    nz = np.flatnonzero(sign != 0)
    for a, b in itertools.pairwise(nz):
        if sign[a] == sign[b]:
            continue
        if b == a + 1:
            roots.append(brentq(f, pts[a], pts[b], xtol=1e-9, rtol=1e-12))
        else:
            zeros = pts[a + 1 : b]  # a flat run at zero: report its midpoint
            roots.append(float(0.5 * (zeros[0] + zeros[-1])))
    return [round(x, 4) for x in roots if x > 0]


# --------------------------------------------------------------------------- POP

def lognormal_cdf(x: NDArray | float, spot: float, t: float, r: float, q: float,
                  sigma: float) -> NDArray:
    """Risk-neutral P(S_t <= x)."""
    x = np.asarray(x, dtype=float)
    with np.errstate(divide="ignore"):
        z = (np.log(np.maximum(x, 0.0) / spot) - (r - q - 0.5 * sigma * sigma) * t) / (sigma * math.sqrt(t))
    return ndtr(z)


def probability_of_profit(legs: list[Leg], spot: float, expiry_t: float, r: float, q: float,
                          sigma: float, bes: list[float], iv_shift: float = 0.0) -> float:
    def pnl(s: float) -> float:
        return float(position_pnl(legs, s, expiry_t, r, q, iv_shift)[0])

    if expiry_t <= 0 or sigma <= 0:
        return 1.0 if pnl(spot) > 0 else 0.0
    edges = [0.0, *bes, math.inf]
    pop = 0.0
    for a, b in itertools.pairwise(edges):
        if a == 0.0:
            mid = spot if math.isinf(b) else 0.5 * b
        else:
            mid = 2.0 * a if math.isinf(b) else 0.5 * (a + b)
        if pnl(mid) > 0:
            hi = 1.0 if math.isinf(b) else float(lognormal_cdf(b, spot, expiry_t, r, q, sigma))
            lo = 0.0 if a == 0.0 else float(lognormal_cdf(a, spot, expiry_t, r, q, sigma))
            pop += hi - lo
    return min(max(pop, 0.0), 1.0)


# --------------------------------------------------------------------------- chart grid

def chart_grid(legs: list[Leg], spot: float, expiry_t: float, sigma: float,
               points: int = 241, extra: list[float] | None = None) -> NDArray:
    """Spot grid centred on the current spot, wide enough for every strike and ~±3.5 SD."""
    strikes = [lg.strike for lg in legs]
    width = min(max(3.5 * sigma * math.sqrt(max(expiry_t, 1e-6)), 0.04), 0.6)
    lo = min(spot * (1 - width), min(strikes) * 0.98)
    hi = max(spot * (1 + width), max(strikes) * 1.02)
    grid = np.linspace(max(lo, 0.0), hi, points)
    keep = [x for x in [*strikes, spot, *(extra or [])] if lo <= x <= hi]
    return np.unique(np.concatenate([grid, keep]))


# --------------------------------------------------------------------------- analyze

def analyze(legs: list[Leg], spot: float, r: float, q: float = 0.0, *,
            elapsed: float = 0.0, target_spot: float | None = None, iv_shift: float = 0.0,
            pop_sigma: float | None = None, points: int = 241) -> StrategyAnalysis:
    if not legs:
        raise ValueError("at least one leg is required")
    expiry_t = min(lg.t for lg in legs)
    elapsed = min(max(elapsed, 0.0), expiry_t)
    target_spot = spot if target_spot is None else target_spot
    if pop_sigma is None:  # GUESS fallback: |qty|-weighted mean leg IV
        w = np.array([abs(lg.qty) for lg in legs], dtype=float)
        pop_sigma = float(np.average([lg.iv for lg in legs], weights=w))
    pop_sigma = max(pop_sigma + iv_shift, 1e-6)

    max_profit, max_loss, exact = _extremes(legs, spot, expiry_t, r, q, iv_shift)
    lo_s, hi_s = search_range(legs, spot, expiry_t)
    bes = breakevens(legs, expiry_t, r, q, iv_shift, lo_s, hi_s)
    pop = probability_of_profit(legs, spot, expiry_t, r, q, pop_sigma, bes, iv_shift)

    rr = None
    if math.isfinite(max_profit) and math.isfinite(max_loss) and max_loss < 0:
        rr = max_profit / abs(max_loss)

    grid = chart_grid(legs, spot, expiry_t, pop_sigma, points, extra=[*bes, target_spot])
    greeks_total, per_leg = net_greeks(legs, target_spot, elapsed, r, q, iv_shift)
    return StrategyAnalysis(
        spots=grid,
        expiry_pnl=position_pnl(legs, grid, expiry_t, r, q, iv_shift),
        target_pnl=position_pnl(legs, grid, elapsed, r, q, iv_shift),
        max_profit=max_profit,
        max_loss=max_loss,
        extremes_exact=exact,
        breakevens=bes,
        reward_to_risk=rr,
        pop=pop,
        net_premium=float(sum(lg.qty * lg.entry_price for lg in legs)),
        net_greeks=greeks_total,
        target_spot=float(target_spot),
        pnl_at_target=float(position_pnl(legs, target_spot, elapsed, r, q, iv_shift)[0]),
        expiry_t=expiry_t,
        elapsed=elapsed,
        legs=per_leg,
    )
