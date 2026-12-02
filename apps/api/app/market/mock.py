"""Mock NSE/BSE market data engine.

Simulates a live-ticking F&O market so the whole app works without a data vendor:

* Spot: correlated geometric Brownian motion per underlying (one market factor),
  stepped every MOCK_TICK_MS in trading-time, during 09:15-15:30 IST (or always when
  MOCK_ALWAYS_OPEN=true).
* India VIX: mean-reverting, moves inversely to index returns.
* Implied vols: ATM level from VIX (indices) or per-stock base vol scaled by VIX, plus
  a put skew and smile in standardised moneyness.
* Option prices: Black-Scholes-Merton from the model IV, rounded to the 0.05 tick, so
  an IV solver recovers the model IV from LTP.
* Open interest: call OI clustered above spot, put OI below, bumps at round strikes;
  it builds through the day and reacts to spot moves (put writing on rallies, call
  writing on falls). Volume accrues with OI churn and ATM turnover.

All sizes (OI scale, spreads, VIX level) are calibrated by eye and are GUESSES.
"""

from __future__ import annotations

import asyncio
import contextlib
import math
from collections import deque
from dataclasses import dataclass, field
from datetime import date, datetime

import numpy as np

from app.config import Settings
from app.market import calendar as cal
from app.market.instruments import INSTRUMENTS, Instrument, Kind
from app.market.models import (
    ChainRow,
    InstrumentOut,
    OptionChain,
    OptionQuote,
    PcrPoint,
    UnderlyingQuote,
)
from app.market.provider import MarketDataError, MarketDataProvider
from app.quant import bsm

TICK_SIZE = 0.05
VIX_REF = 12.5          # long-run India VIX level the engine reverts to (GUESS)
TRADING_SECONDS_PER_YEAR = 252 * 6.25 * 3600

# Peak per-strike OI (contracts) on the nearest expiry. GUESSES.
OI_SCALE = {
    "NIFTY": 150_000,
    "SENSEX": 90_000,
    "BANKNIFTY": 45_000,
    "FINNIFTY": 8_000,
    "MIDCPNIFTY": 12_000,
}
STOCK_OI_SCALE = 4_000
EXPIRY_OI_FACTOR = [1.0, 0.5, 0.32, 0.22, 0.15, 0.1, 0.08]


def _round_tick(x: np.ndarray) -> np.ndarray:
    return np.maximum(np.round(x / TICK_SIZE) * TICK_SIZE, TICK_SIZE)


@dataclass
class _Book:
    """State of one expiry's chain."""

    expiry: date
    strikes: np.ndarray
    call_oi: np.ndarray
    put_oi: np.ndarray
    call_prev_oi: np.ndarray
    put_prev_oi: np.ndarray
    call_vol: np.ndarray
    put_vol: np.ndarray
    call_prev_px: np.ndarray
    put_prev_px: np.ndarray


@dataclass
class _Sim:
    inst: Instrument
    spot: float
    prev_close: float
    open: float
    high: float
    low: float
    session: date
    beta: float
    books: dict[date, _Book] = field(default_factory=dict)
    pcr_hist: deque[PcrPoint] = field(default_factory=lambda: deque(maxlen=500))


class MockMarketDataProvider(MarketDataProvider):
    name = "mock"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.r = settings.risk_free_rate
        self.rng = np.random.default_rng(settings.mock_seed)
        self.tick_s = settings.mock_tick_ms / 1000.0
        self._task: asyncio.Task | None = None
        self._ticks = 0
        now = cal.now_ist()
        self.vix_prev_close = VIX_REF * float(np.exp(self.rng.normal(0, 0.08)))
        self.vix_value = self.vix_prev_close
        self.sims: dict[str, _Sim] = {}
        for inst in INSTRUMENTS.values():
            # Start each underlying a little away from its reference price.
            px = inst.ref_price * float(np.exp(self.rng.normal(0, inst.base_vol / 16)))
            self.sims[inst.symbol] = _Sim(
                inst=inst, spot=px, prev_close=px, open=px, high=px, low=px,
                session=now.date(), beta=0.92 if inst.kind == Kind.INDEX else 0.55,
            )
        for sim in self.sims.values():
            self._sync_books(sim, now)
            # Seed some intraday movement so the first chain is not flat.
            sim.spot *= float(np.exp(self.rng.normal(0, self._realised_vol(sim) / 40)))
            sim.high, sim.low = max(sim.high, sim.spot), min(sim.low, sim.spot)

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(self.tick_s)
            now = cal.now_ist()
            if self.settings.mock_always_open or cal.market_status(now) == cal.MarketStatus.OPEN:
                self.step(now)

    # ------------------------------------------------------------------ simulation

    def _atm_vol(self, sim: _Sim, t: float) -> float:
        """Implied ATM vol for an expiry t years away."""
        vix_ratio = self.vix_value / VIX_REF
        if sim.inst.kind == Kind.INDEX:
            level = sim.inst.base_vol * vix_ratio
            # Mild upward-sloping term structure: weeklies trade a bit below VIX.
            return level * (0.92 + 0.08 * min(t * 12.0, 1.0))
        return sim.inst.base_vol * (0.7 + 0.3 * vix_ratio)

    def _realised_vol(self, sim: _Sim) -> float:
        return 0.85 * self._atm_vol(sim, 30 / 365)

    def _iv_curve(self, sim: _Sim, strikes: np.ndarray, fwd: float, t: float) -> np.ndarray:
        atm = self._atm_vol(sim, t)
        m = np.log(strikes / fwd) / (atm * math.sqrt(max(t, 2 / 365)))
        # Flat wings past 3.5 standard deviations: an unbounded quadratic smile makes far-OTM
        # premiums fall towards the money on short-dated expiries (a vertical-spread arbitrage).
        m = np.clip(m, -3.5, 3.5)
        skew = -0.075 if sim.inst.kind == Kind.INDEX else -0.045
        iv = atm * (1.0 + skew * m + 0.028 * m * m)
        return np.clip(iv, 0.6 * atm, 3.0 * atm)

    def _forward(self, sim: _Sim, spot: float, t: float) -> float:
        return spot * math.exp((self.r - sim.inst.dividend_yield) * t)

    def _new_book(self, sim: _Sim, expiry: date, rank: int, now: datetime) -> _Book:
        inst = sim.inst
        step = inst.strike_step
        center = round(sim.prev_close / step) * step
        n = inst.strikes_each_side
        strikes = center + step * np.arange(-n, n + 1, dtype=float)
        strikes = strikes[strikes > 0]

        t = cal.year_fraction(expiry, now)
        atm = self._atm_vol(sim, t)
        x = np.log(strikes / sim.prev_close) / (atm * math.sqrt(max(t, 3 / 365)))
        scale = OI_SCALE.get(inst.symbol, STOCK_OI_SCALE)
        scale *= EXPIRY_OI_FACTOR[min(rank, len(EXPIRY_OI_FACTOR) - 1)]
        rnd = np.where(np.isclose(np.mod(strikes, step * 10), 0), 1.8,
                       np.where(np.isclose(np.mod(strikes, step * 2), 0), 1.2, 1.0))
        noise = lambda: np.exp(self.rng.normal(0, 0.25, strikes.size))
        call_oi = scale * np.exp(-0.5 * ((x - 0.55) / 0.85) ** 2) * rnd * noise()
        put_oi = scale * 1.05 * np.exp(-0.5 * ((x + 0.55) / 0.85) ** 2) * rnd * noise()
        call_oi, put_oi = np.maximum(call_oi, 25), np.maximum(put_oi, 25)
        call_prev = call_oi / np.exp(self.rng.normal(0.04, 0.12, strikes.size))
        put_prev = put_oi / np.exp(self.rng.normal(0.04, 0.12, strikes.size))

        # Previous-close option prices: spot at prev close, one session earlier,
        # IV off the previous VIX close.
        prev_t = cal.year_fraction(expiry, cal.expiry_datetime(cal.previous_trading_day(now.date())))
        saved_vix, self.vix_value = self.vix_value, self.vix_prev_close
        fwd = self._forward(sim, sim.prev_close, prev_t)
        iv = self._iv_curve(sim, strikes, fwd, prev_t)
        self.vix_value = saved_vix
        q = inst.dividend_yield
        call_px = _round_tick(bsm.price(sim.prev_close, strikes, prev_t, self.r, iv, True, q))
        put_px = _round_tick(bsm.price(sim.prev_close, strikes, prev_t, self.r, iv, False, q))

        turnover = 0.6 * np.exp(-0.5 * x * x)
        return _Book(
            expiry=expiry, strikes=strikes,
            call_oi=call_oi, put_oi=put_oi,
            call_prev_oi=call_prev, put_prev_oi=put_prev,
            call_vol=call_oi * turnover * noise(), put_vol=put_oi * turnover * noise(),
            call_prev_px=call_px, put_prev_px=put_px,
        )

    def _sync_books(self, sim: _Sim, now: datetime) -> None:
        listed = cal.expiries_for(sim.inst, now)
        for exp in list(sim.books):
            if exp not in listed:
                del sim.books[exp]
        for rank, exp in enumerate(listed):
            if exp not in sim.books:
                sim.books[exp] = self._new_book(sim, exp, rank, now)

    def _roll_session(self, sim: _Sim, now: datetime) -> None:
        """New trading day: today's last price becomes the previous close."""
        sim.session = now.date()
        sim.prev_close = sim.open = sim.high = sim.low = sim.spot
        sim.books.clear()
        sim.pcr_hist.clear()
        self._sync_books(sim, now)

    def step(self, now: datetime | None = None) -> None:
        """Advance the whole market by one tick."""
        now = now or cal.now_ist()
        self._ticks += 1
        dt = self.tick_s / TRADING_SECONDS_PER_YEAR
        z_mkt = float(self.rng.normal())

        # India VIX: log mean reversion + inverse response to the market factor.
        vix_log = math.log(self.vix_value)
        vix_log += 0.0008 * (math.log(VIX_REF) - vix_log)
        vix_log += -2.6 * 0.12 * math.sqrt(dt) * z_mkt + 0.6 * math.sqrt(dt) * self.rng.normal()
        if any(s.session != now.date() for s in self.sims.values()):
            self.vix_prev_close = self.vix_value
        self.vix_value = float(min(max(math.exp(vix_log), 8.0), 45.0))

        sample_pcr = self._ticks % max(1, round(60 / self.tick_s)) == 0
        for sim in self.sims.values():
            if sim.session != now.date():
                self._roll_session(sim, now)
            sigma = self._realised_vol(sim)
            z = sim.beta * z_mkt + math.sqrt(1 - sim.beta**2) * float(self.rng.normal())
            ret = sigma * math.sqrt(dt) * z - 0.5 * sigma * sigma * dt
            sim.spot *= math.exp(ret)
            sim.high, sim.low = max(sim.high, sim.spot), min(sim.low, sim.spot)
            if self._ticks % 300 == 0:
                self._sync_books(sim, now)
            for book in sim.books.values():
                self._step_oi(sim, book, ret)
            if sample_pcr:
                book = sim.books[min(sim.books)]
                sim.pcr_hist.append(PcrPoint(timestamp=now, spot=round(sim.spot, 2),
                                             pcr=round(self._pcr(book), 4)))

    def _step_oi(self, sim: _Sim, book: _Book, ret: float) -> None:
        k = book.strikes
        width = sim.spot * max(self._realised_vol(sim), 0.05) * 0.06
        w = np.exp(-0.5 * ((k - sim.spot) / width) ** 2)
        n = k.size
        # Rally -> put writing / call unwinding near ATM; selloff -> the reverse.
        sens = 18.0
        call_g = 4e-6 + w * (-sens * ret) + self.rng.normal(0, 2.5e-4, n) * (0.3 + w)
        put_g = 4e-6 + w * (sens * ret) + self.rng.normal(0, 2.5e-4, n) * (0.3 + w)
        new_call = np.maximum(book.call_oi * (1 + call_g), 25)
        new_put = np.maximum(book.put_oi * (1 + put_g), 25)
        churn = 2.5e-4 * w + 2e-5
        book.call_vol += np.abs(new_call - book.call_oi) * 3 + book.call_oi * churn
        book.put_vol += np.abs(new_put - book.put_oi) * 3 + book.put_oi * churn
        book.call_oi, book.put_oi = new_call, new_put

    # ------------------------------------------------------------------ analytics

    @staticmethod
    def _pcr(book: _Book) -> float:
        return float(book.put_oi.sum() / max(book.call_oi.sum(), 1.0))

    @staticmethod
    def _max_pain(book: _Book) -> float:
        k = book.strikes
        settle = k[:, None]
        pain = (np.maximum(settle - k[None, :], 0) * book.call_oi[None, :]).sum(1) + (
            np.maximum(k[None, :] - settle, 0) * book.put_oi[None, :]).sum(1)
        return float(k[int(np.argmin(pain))])

    # ------------------------------------------------------------------ provider API

    def _sim(self, symbol: str) -> _Sim:
        sim = self.sims.get(symbol.upper())
        if sim is None:
            raise MarketDataError(f"Unknown symbol {symbol!r}")
        return sim

    def instruments(self) -> list[InstrumentOut]:
        return [
            InstrumentOut(symbol=i.symbol, name=i.name, exchange=i.exchange, kind=i.kind,
                          lot_size=i.lot_size, strike_step=i.strike_step,
                          has_weekly=i.has_weekly)
            for i in INSTRUMENTS.values()
        ]

    def expiries(self, symbol: str) -> list[date]:
        return sorted(self._sim(symbol).books)

    def vix(self) -> float:
        return round(self.vix_value, 2)

    def _near_monthly(self, sim: _Sim, now: datetime) -> date:
        return cal.monthly_expiries(sim.inst.exchange, now.date(), 1)[0]

    def quote(self, symbol: str) -> UnderlyingQuote:
        sim = self._sim(symbol)
        now = cal.now_ist()
        fut_t = cal.year_fraction(self._near_monthly(sim, now), now)
        chg = sim.spot - sim.prev_close
        return UnderlyingQuote(
            symbol=sim.inst.symbol, spot=round(sim.spot, 2), prev_close=round(sim.prev_close, 2),
            change=round(chg, 2), change_pct=round(100 * chg / sim.prev_close, 2),
            open=round(sim.open, 2), high=round(sim.high, 2), low=round(sim.low, 2),
            futures=round(self._forward(sim, sim.spot, fut_t), 2), timestamp=now,
        )

    def pcr_history(self, symbol: str) -> list[PcrPoint]:
        return list(self._sim(symbol).pcr_hist)

    def option_chain(self, symbol: str, expiry: date | None = None,
                     strikes: int | None = None) -> OptionChain:
        sim = self._sim(symbol)
        now = cal.now_ist()
        if not sim.books:
            self._sync_books(sim, now)
        expiries = sorted(sim.books)
        expiry = expiry or expiries[0]
        book = sim.books.get(expiry)
        if book is None:
            raise MarketDataError(f"No {sim.inst.symbol} contract expiring {expiry.isoformat()}")

        inst, s, k = sim.inst, sim.spot, book.strikes
        q = inst.dividend_yield
        t = cal.year_fraction(expiry, now)
        fwd = self._forward(sim, s, t)
        iv = self._iv_curve(sim, k, fwd, t)

        call_px = _round_tick(bsm.price(s, k, t, self.r, iv, True, q))
        put_px = _round_tick(bsm.price(s, k, t, self.r, iv, False, q))
        cg = bsm.greeks(s, k, t, self.r, iv, True, q)
        pg = bsm.greeks(s, k, t, self.r, iv, False, q)

        atm_idx = int(np.argmin(np.abs(k - s)))
        lo, hi = 0, k.size
        if strikes is not None:
            lo, hi = max(0, atm_idx - strikes), min(k.size, atm_idx + strikes + 1)

        def quote(i: int, px: np.ndarray, prev_px: np.ndarray, oi: np.ndarray,
                  prev_oi: np.ndarray, vol: np.ndarray, g: dict, call: bool) -> OptionQuote:
            ltp = float(px[i])
            half = max(TICK_SIZE, round(ltp * (0.002 if inst.kind == Kind.INDEX else 0.006) / TICK_SIZE) * TICK_SIZE)
            change = ltp - float(prev_px[i])
            itm = k[i] < s if call else k[i] > s
            return OptionQuote(
                ltp=round(ltp, 2), change=round(change, 2),
                change_pct=round(100 * change / float(prev_px[i]), 2),
                bid=round(max(ltp - half, TICK_SIZE), 2), ask=round(ltp + half, 2),
                volume=int(vol[i]), oi=int(oi[i]), oi_change=int(oi[i]) - int(prev_oi[i]),
                iv=round(float(iv[i]) * 100, 2),
                delta=round(float(g["delta"][i]), 4), gamma=round(float(g["gamma"][i]), 6),
                theta=round(float(g["theta"][i]), 2), vega=round(float(g["vega"][i]), 2),
                rho=round(float(g["rho"][i]), 2),
                moneyness="ATM" if i == atm_idx else ("ITM" if itm else "OTM"),
            )

        rows = [
            ChainRow(
                strike=float(k[i]),
                ce=quote(i, call_px, book.call_prev_px, book.call_oi, book.call_prev_oi,
                         book.call_vol, cg, True),
                pe=quote(i, put_px, book.put_prev_px, book.put_oi, book.put_prev_oi,
                         book.put_vol, pg, False),
            )
            for i in range(lo, hi)
        ]
        fut_t = cal.year_fraction(self._near_monthly(sim, now), now)
        chg = s - sim.prev_close
        return OptionChain(
            symbol=inst.symbol, exchange=inst.exchange, expiry=expiry, expiries=expiries,
            lot_size=inst.lot_size, strike_step=inst.strike_step,
            spot=round(s, 2), spot_change=round(chg, 2),
            spot_change_pct=round(100 * chg / sim.prev_close, 2),
            futures=round(self._forward(sim, s, fut_t), 2), vix=self.vix(),
            pcr=round(self._pcr(book), 2), max_pain=self._max_pain(book),
            atm_strike=float(k[atm_idx]), days_to_expiry=round(t * 365, 3),
            risk_free_rate=self.r,
            market_status=cal.market_status(now), timestamp=now,
            total_strikes=int(k.size), rows=rows,
        )
