"""Implied volatility from an option's market premium (LTP).

Vectorised Newton-Raphson on the BSM price, started from the Manaster-Koehler /
Brenner-Subrahmanyam guess, with a per-element Brent fallback for anything that
does not converge (deep ITM/OTM options with tiny vega, very short expiries).

Prices outside the no-arbitrage bounds have no implied vol; those elements come
back as NaN so callers can show "—" instead of a made-up number.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.optimize import brentq

from app.quant import bsm

SIGMA_MIN = 1e-4  # 0.01% annualised
SIGMA_MAX = 10.0  # 1000% annualised
PRICE_TOL = 1e-8  # ₹ per unit
SIGMA_TOL = 1e-12
MAX_NEWTON_ITERS = 40


def no_arbitrage_bounds(s, k, t, r, is_call, q=0.0) -> tuple[NDArray, NDArray]:
    """(lower, upper) premium bounds for a European option."""
    s, k, t, r, q = (np.asarray(v, dtype=float) for v in (s, k, t, r, q))
    is_call = np.asarray(is_call, dtype=bool)
    tt = np.maximum(t, 0.0)
    sq, kr = s * np.exp(-q * tt), k * np.exp(-r * tt)
    lower = np.where(is_call, np.maximum(sq - kr, 0.0), np.maximum(kr - sq, 0.0))
    upper = np.where(is_call, sq, kr)
    return lower, upper


def _initial_guess(s, k, t, r, q, p) -> NDArray:
    fwd = s * np.exp((r - q) * t)
    mk = np.sqrt(2.0 * np.abs(np.log(fwd / k)) / t)  # Manaster-Koehler
    bs = np.sqrt(2.0 * np.pi / t) * p / s  # Brenner-Subrahmanyam (ATM)
    return np.clip(np.maximum(mk, bs), 0.05, 3.0)


def implied_vol(market_price: ArrayLike, s: ArrayLike, k: ArrayLike, t: ArrayLike,
                r: ArrayLike, is_call: ArrayLike, q: ArrayLike = 0.0) -> NDArray:
    """Annualised implied vol (decimal) per element; NaN where none exists."""
    p, s, k, t, r, q = (np.asarray(v, dtype=float) for v in (market_price, s, k, t, r, q))
    is_call = np.asarray(is_call, dtype=bool)
    p, s, k, t, r, q, is_call = np.broadcast_arrays(p, s, k, t, r, q, is_call)
    shape = p.shape
    p, s, k, t, r, q, is_call = (a.ravel() for a in (p, s, k, t, r, q, is_call))

    lower, upper = no_arbitrage_bounds(s, k, t, r, is_call, q)
    # A premium sitting on the lower bound has zero time value: IV is 0 / undefined.
    valid = (t > 0) & (p > lower + PRICE_TOL) & (p < upper) & np.isfinite(p)
    out = np.full(p.shape, np.nan)
    if not valid.any():
        return out.reshape(shape)

    idx = np.flatnonzero(valid)
    ps, ss, ks, ts, rs, qs, cs = (a[idx] for a in (p, s, k, t, r, q, is_call))
    # Solve on the out-of-the-money side: an ITM premium is mostly intrinsic, so its vega
    # is tiny relative to the price and the root is badly conditioned. Put-call parity
    # (C - P = S e^-qt - K e^-rt) gives the OTM option with the same IV.
    parity = ss * np.exp(-qs * ts) - ks * np.exp(-rs * ts)
    itm = np.where(cs, parity > 0, parity < 0)
    ps = np.where(itm, np.where(cs, ps - parity, ps + parity), ps)
    cs = np.where(itm, ~cs, cs)
    sigma = _initial_guess(ss, ks, ts, rs, qs, ps)
    done = np.zeros(idx.size, dtype=bool)
    for _ in range(MAX_NEWTON_ITERS):
        diff = bsm.price(ss, ks, ts, rs, sigma, cs, qs) - ps
        vega = bsm.greeks(ss, ks, ts, rs, sigma, cs, qs)["vega"] * 100.0  # per 1.00 vol
        ok = vega > 1e-12
        step = np.where(ok, diff / np.where(ok, vega, 1.0), 0.0)
        new = np.clip(sigma - step, SIGMA_MIN, SIGMA_MAX)
        # Converged when the premium matches or Newton has stopped moving sigma (deep OTM
        # premiums are tiny, so a sigma tolerance is the meaningful one there).
        done |= (np.abs(diff) < PRICE_TOL * 1e-3) | (ok & (np.abs(new - sigma) < SIGMA_TOL))
        sigma = np.where(done, sigma, new)
        if done.all():
            break
    # Anything that stalled on vega or got pinned to a bound goes to Brent.
    done &= (sigma > SIGMA_MIN) & (sigma < SIGMA_MAX)
    done &= np.abs(bsm.price(ss, ks, ts, rs, sigma, cs, qs) - ps) < np.maximum(PRICE_TOL, 1e-6 * ps)

    for j in np.flatnonzero(~done):
        sigma[j] = _brent(ps[j], ss[j], ks[j], ts[j], rs[j], qs[j], bool(cs[j]))
    out[idx] = sigma
    return out.reshape(shape)


def _brent(p, s, k, t, r, q, call) -> float:
    def f(sig: float) -> float:
        return float(bsm.price(s, k, t, r, sig, call, q)) - p

    lo, hi = f(SIGMA_MIN), f(SIGMA_MAX)
    if lo > 0 or hi < 0:  # price below the 0.01%-vol value or above 1000%: report NaN
        return float("nan")
    return float(brentq(f, SIGMA_MIN, SIGMA_MAX, xtol=1e-13, rtol=4 * np.finfo(float).eps, maxiter=200))
