"""Turns raw per-strike broker quotes into the normalized `OptionChain`.

All adapters (Upstox, Angel One, bhavcopy) go through `build_chain`, so IV and Greeks are always
computed the same way: IV solved from the LTP with the shared BSM/IV engine (broker-supplied IV
is only a fallback when the solver has no answer), Greeks from BSM at that IV. PCR and max pain
use the full chain before the ATM ± n window is cut.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date, datetime

import numpy as np

from app.market import calendar as cal
from app.market.instruments import get_instrument
from app.market.models import ChainRow, OptionChain, OptionQuote
from app.quant import bsm
from app.quant.iv import implied_vol


@dataclass
class RawQuote:
    ltp: float = 0.0
    close: float | None = None  # previous close, for change / change %
    bid: float | None = None
    ask: float | None = None
    volume: int = 0  # contracts
    oi: int = 0  # contracts
    prev_oi: int | None = None
    broker_iv: float | None = None  # percent, only used if our solver fails
    instrument_key: str | None = None


@dataclass
class RawStrike:
    strike: float
    ce: RawQuote
    pe: RawQuote


def max_pain(strikes: np.ndarray, call_oi: np.ndarray, put_oi: np.ndarray) -> float:
    settle = strikes[:, None]
    pain = (np.maximum(settle - strikes[None, :], 0) * call_oi[None, :]).sum(1) + (
        np.maximum(strikes[None, :] - settle, 0) * put_oi[None, :]).sum(1)
    return float(strikes[int(np.argmin(pain))])


def build_chain(*, symbol: str, expiry: date, spot: float, rows: list[RawStrike],
                now: datetime, r: float, q: float | None = None, expiries: list[date] | None = None,
                futures: float | None = None, vix: float | None = None,
                strikes: int | None = None, iv_override: float | None = None,
                lot_size: int | None = None, strike_step: float | None = None,
                volume_in_units: bool = True) -> OptionChain:
    """`iv_override` (decimal) skips the solver: used by the EOD mode's editable BSM inputs.

    Brokers and NSE report OI and volume in units (shares); the normalized chain uses
    contracts, like the mock engine, so they are divided by the lot size when
    `volume_in_units` is set."""
    if not rows:
        raise ValueError(f"no strikes for {symbol} {expiry}")
    inst = get_instrument(symbol)
    q = (inst.dividend_yield if inst else 0.0) if q is None else q
    rows = sorted(rows, key=lambda x: x.strike)
    lot = lot_size or (inst.lot_size if inst else 1)
    per = lot if volume_in_units and lot > 1 else 1
    k = np.array([x.strike for x in rows], dtype=float)
    t = max(cal.year_fraction(expiry, now), 0.0)

    def side(get, call: bool):
        quotes = [get(x) for x in rows]
        ltp = np.array([qq.ltp for qq in quotes], dtype=float)
        if iv_override is not None:
            iv = np.full(k.shape, iv_override)
        else:
            iv = np.full(k.shape, np.nan)
            ok = ltp > 0
            if ok.any() and t > 0:
                iv[ok] = implied_vol(ltp[ok], spot, k[ok], t, r, call, q)
            fallback = np.array([(qq.broker_iv or 0.0) / 100.0 for qq in quotes])
            iv = np.where(np.isnan(iv) & (fallback > 0), fallback, iv)
        sigma = np.nan_to_num(iv, nan=0.0)
        g = bsm.greeks(spot, k, t, r, sigma, call, q)
        return quotes, iv, g

    ce_q, ce_iv, ce_g = side(lambda x: x.ce, True)
    pe_q, pe_iv, pe_g = side(lambda x: x.pe, False)

    atm = int(np.argmin(np.abs(k - spot)))
    lo, hi = 0, k.size
    if strikes is not None:
        lo, hi = max(0, atm - strikes), min(k.size, atm + strikes + 1)

    def quote(qq: RawQuote, iv: float, g: dict, i: int, call: bool) -> OptionQuote:
        prev = qq.close if qq.close and qq.close > 0 else None
        change = qq.ltp - prev if prev else 0.0
        itm = k[i] < spot if call else k[i] > spot
        return OptionQuote(
            ltp=round(qq.ltp, 2), change=round(change, 2),
            change_pct=round(100 * change / prev, 2) if prev else 0.0,
            bid=round(qq.bid if qq.bid is not None else qq.ltp, 2),
            ask=round(qq.ask if qq.ask is not None else qq.ltp, 2),
            volume=int(qq.volume // per), oi=int(qq.oi // per),
            oi_change=int((qq.oi - qq.prev_oi) // per) if qq.prev_oi is not None else 0,
            iv=0.0 if math.isnan(iv) else round(iv * 100, 2),
            delta=round(float(g["delta"][i]), 4), gamma=round(float(g["gamma"][i]), 6),
            theta=round(float(g["theta"][i]), 2), vega=round(float(g["vega"][i]), 2),
            rho=round(float(g["rho"][i]), 2),
            moneyness="ATM" if i == atm else ("ITM" if itm else "OTM"),
            instrument_key=qq.instrument_key,
        )

    out_rows = [ChainRow(strike=float(k[i]), ce=quote(ce_q[i], ce_iv[i], ce_g, i, True),
                         pe=quote(pe_q[i], pe_iv[i], pe_g, i, False)) for i in range(lo, hi)]
    call_oi = np.array([x.oi for x in ce_q], dtype=float) / per
    put_oi = np.array([x.oi for x in pe_q], dtype=float) / per
    step = strike_step or (float(np.min(np.diff(k))) if k.size > 1 else 1.0)
    return OptionChain(
        symbol=symbol.upper(), exchange=inst.exchange if inst else "NSE", expiry=expiry,
        expiries=sorted(expiries) if expiries else [expiry],
        lot_size=lot, strike_step=step,
        spot=round(spot, 2), spot_change=0.0, spot_change_pct=0.0,
        futures=round(futures if futures else float(bsm.forward(spot, t, r, q)), 2),
        vix=round(vix or 0.0, 2),
        pcr=round(float(put_oi.sum() / max(call_oi.sum(), 1.0)), 2),
        max_pain=max_pain(k, call_oi, put_oi), atm_strike=float(k[atm]),
        days_to_expiry=round(t * 365, 3), risk_free_rate=r,
        market_status=cal.market_status(now), timestamp=now,
        total_strikes=int(k.size), rows=out_rows,
    )


# --------------------------------------------------------------------------- trading symbols

_MONTHS = {m: i for i, m in enumerate(
    ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}
_WEEKLY_MONTH = {**{str(i): i for i in range(1, 10)}, "O": 10, "N": 11, "D": 12}

# NSE monthly: NIFTY25DEC26000CE  | NSE weekly: NIFTY2512326000CE (YY, M in 1-9/O/N/D, DD)
# Angel One:   NIFTY30DEC2526000CE (DD MMM YY)
_RE_MONTHLY = re.compile(r"^([A-Z&\-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)"
                         r"(\d+(?:\.\d+)?)(CE|PE)$")
_RE_WEEKLY = re.compile(r"^([A-Z&\-]+?)(\d{2})([1-9OND])(\d{2})(\d+(?:\.\d+)?)(CE|PE)$")
_RE_DMY = re.compile(r"^([A-Z&\-]+?)(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)"
                     r"(\d{2})(\d+(?:\.\d+)?)(CE|PE)$")
# Upstox display form: "NIFTY 26000 CE 30 DEC 25"
_RE_SPACED = re.compile(r"^([A-Z&\-]+)\s+(\d+(?:\.\d+)?)\s+(CE|PE)\s+(\d{1,2})\s+"
                        r"(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+(\d{2})$")


@dataclass(frozen=True)
class ParsedOption:
    underlying: str
    expiry: date | None  # None for the monthly form: the exact day needs the expiry calendar
    expiry_month: tuple[int, int]  # (year, month)
    strike: float
    option_type: str


def parse_option_symbol(sym: str, style: str = "nse") -> ParsedOption | None:
    """Best-effort parse of an option trading symbol; None if it is not an option.

    The NSE monthly form (NIFTY25DEC26000CE) and Angel One's DDMMMYY form (NIFTY30DEC2526000CE)
    are ambiguous on their own, so the caller says which one its broker uses with `style`
    ("nse" or "angel")."""
    raw = " ".join(sym.upper().split())
    if m := _RE_SPACED.match(raw):
        und, strike, ot, dd, mon, yy = m.groups()
        exp = _safe_date(2000 + int(yy), _MONTHS[mon], int(dd))
        if exp is not None:
            return ParsedOption(und, exp, (exp.year, exp.month), float(strike), ot)
    s = raw.replace(" ", "")
    if style == "angel" and (m := _RE_DMY.match(s)):
        und, dd, mon, yy, strike, ot = m.groups()
        exp = _safe_date(2000 + int(yy), _MONTHS[mon], int(dd))
        if exp is not None and float(strike) > 0:
            return ParsedOption(und, exp, (exp.year, exp.month), float(strike), ot)
        return None
    if m := _RE_WEEKLY.match(s):
        und, yy, mo, dd, strike, ot = m.groups()
        exp = _safe_date(2000 + int(yy), _WEEKLY_MONTH[mo], int(dd))
        if exp is not None:
            return ParsedOption(und, exp, (exp.year, exp.month), float(strike), ot)
    if m := _RE_MONTHLY.match(s):
        und, yy, mon, strike, ot = m.groups()
        return ParsedOption(und, None, (2000 + int(yy), _MONTHS[mon]), float(strike), ot)
    return None


def _safe_date(y: int, m: int, d: int) -> date | None:
    try:
        return date(y, m, d)
    except ValueError:
        return None
