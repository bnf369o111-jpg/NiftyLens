"""Vectorised Black-Scholes-Merton pricing and Greeks for European options.

All NSE/BSE index and stock options are European-style, so BSM with a continuous
dividend yield q is the standard model.

Conventions (shared by the whole quant package):
  * sigma, r, q are annualised decimals (0.14 = 14%).
  * t is in years (ACT/365, calendar time).
  * delta, gamma are per unit of underlying.
  * theta is ₹ per calendar day (annual theta / 365).
  * vega and rho are ₹ per 1 percentage point (annual sensitivity / 100).

Every function broadcasts over numpy arrays. Degenerate inputs are handled
explicitly instead of producing NaN:
  * sigma <= 0 or t <= 0: the sigma -> 0 limit of BSM. The option is worth its
    discounted intrinsic value on the forward (plain intrinsic once expired), delta
    is the 0/1 step (0.5 exactly at the money), gamma and vega are 0, and theta/rho
    keep only their carry terms (0 once expired).
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.special import ndtr

_SQRT_2PI = np.sqrt(2.0 * np.pi)
DAYS_PER_YEAR = 365.0


def norm_pdf(x: NDArray) -> NDArray:
    return np.exp(-0.5 * x * x) / _SQRT_2PI


def _prep(s, k, t, r, sigma, is_call, q):
    s, k, t, r, q, sigma = (np.asarray(v, dtype=float) for v in (s, k, t, r, q, sigma))
    is_call = np.asarray(is_call, dtype=bool)
    return np.broadcast_arrays(s, k, t, r, q, sigma, is_call)


def _d1_d2(s, k, t, r, q, sigma):
    """d1, d2 where well defined (t > 0, sigma > 0); 0 elsewhere so callers can mask."""
    live = (t > 0) & (sigma > 0)
    t_ = np.where(live, t, 1.0)
    sig_ = np.where(live, sigma, 1.0)
    vol_t = sig_ * np.sqrt(t_)
    with np.errstate(divide="ignore"):  # S = 0 gives d1 = -inf, which ndtr handles
        d1 = (np.log(s / k) + (r - q + 0.5 * sig_ * sig_) * t_) / vol_t
    d2 = d1 - vol_t
    return np.where(live, d1, 0.0), np.where(live, d2, 0.0), live


def forward(s: ArrayLike, t: ArrayLike, r: ArrayLike, q: ArrayLike = 0.0) -> NDArray:
    s, t, r, q = (np.asarray(v, dtype=float) for v in (s, t, r, q))
    return s * np.exp((r - q) * np.maximum(t, 0.0))


def intrinsic(s: ArrayLike, k: ArrayLike, is_call: ArrayLike) -> NDArray:
    s, k = np.asarray(s, dtype=float), np.asarray(k, dtype=float)
    return np.where(np.asarray(is_call, dtype=bool), np.maximum(s - k, 0.0), np.maximum(k - s, 0.0))


def price(s: ArrayLike, k: ArrayLike, t: ArrayLike, r: ArrayLike, sigma: ArrayLike,
          is_call: ArrayLike, q: ArrayLike = 0.0) -> NDArray:
    """Theoretical BSM premium per unit."""
    s, k, t, r, q, sigma, is_call = _prep(s, k, t, r, sigma, is_call, q)
    d1, d2, live = _d1_d2(s, k, t, r, q, sigma)
    tt = np.maximum(t, 0.0)
    df_q, df_r = np.exp(-q * tt), np.exp(-r * tt)
    call = s * df_q * ndtr(d1) - k * df_r * ndtr(d2)
    put = k * df_r * ndtr(-d2) - s * df_q * ndtr(-d1)
    bsm = np.where(is_call, call, put)

    # sigma -> 0 limit: discounted intrinsic on the forward. At t <= 0 this is intrinsic.
    fwd_call = np.maximum(s * df_q - k * df_r, 0.0)
    fwd_put = np.maximum(k * df_r - s * df_q, 0.0)
    flat = np.where(is_call, fwd_call, fwd_put)
    return np.where(live, bsm, flat)


def greeks(s: ArrayLike, k: ArrayLike, t: ArrayLike, r: ArrayLike, sigma: ArrayLike,
           is_call: ArrayLike, q: ArrayLike = 0.0) -> dict[str, NDArray]:
    """Delta, gamma, theta (₹/day), vega (₹/vol pt) and rho (₹/rate pt) per unit."""
    s, k, t, r, q, sigma, is_call = _prep(s, k, t, r, sigma, is_call, q)
    d1, d2, live = _d1_d2(s, k, t, r, q, sigma)
    tt = np.where(live, t, 1.0)
    sig = np.where(live, sigma, 1.0)
    df_q, df_r = np.exp(-q * tt), np.exp(-r * tt)
    sqrt_t = np.sqrt(tt)
    pdf_d1 = norm_pdf(d1)

    delta = np.where(is_call, df_q * ndtr(d1), -df_q * ndtr(-d1))
    gamma = df_q * pdf_d1 / (s * sig * sqrt_t)
    vega = s * df_q * pdf_d1 * sqrt_t / 100.0
    common = -(s * df_q * pdf_d1 * sig) / (2.0 * sqrt_t)
    theta_call = common - r * k * df_r * ndtr(d2) + q * s * df_q * ndtr(d1)
    theta_put = common + r * k * df_r * ndtr(-d2) - q * s * df_q * ndtr(-d1)
    theta = np.where(is_call, theta_call, theta_put) / DAYS_PER_YEAR
    rho = np.where(is_call, k * tt * df_r * ndtr(d2), -k * tt * df_r * ndtr(-d2)) / 100.0

    # Dead options (expired, or zero vol): the sigma -> 0 limit, where N(d1) = N(d2) is the
    # 0/1 step on the forward and pdf(d1) = 0. Theta and rho keep their carry terms while
    # t > 0; everything but delta is 0 once expired.
    t0 = np.maximum(t, 0.0)
    dq, dr = np.exp(-q * t0), np.exp(-r * t0)
    fwd_moneyness = s * dq - k * dr
    n = np.where(fwd_moneyness > 0, 1.0, np.where(fwd_moneyness < 0, 0.0, 0.5))
    alive = (t > 0).astype(float)
    dead_delta = np.where(is_call, dq * n, -dq * (1.0 - n))
    dead_theta = alive * np.where(
        is_call, -r * k * dr * n + q * s * dq * n,
        r * k * dr * (1.0 - n) - q * s * dq * (1.0 - n)) / DAYS_PER_YEAR
    dead_rho = alive * np.where(is_call, k * t0 * dr * n, -k * t0 * dr * (1.0 - n)) / 100.0
    zero = np.zeros_like(s)
    return {
        "delta": np.where(live, delta, dead_delta),
        "gamma": np.where(live, gamma, zero),
        "theta": np.where(live, theta, dead_theta),
        "vega": np.where(live, vega, zero),
        "rho": np.where(live, rho, dead_rho),
    }
