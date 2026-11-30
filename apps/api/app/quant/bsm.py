"""Vectorised Black-Scholes-Merton pricing and Greeks for European options.

All NSE/BSE index and stock options are European-style and cash/physically settled
at expiry, so BSM with a continuous dividend yield q is the standard model.

Conventions:
  * sigma, r, q are annualised decimals (0.14 = 14%).
  * t is in years (ACT/365).
  * theta is per calendar day, vega and rho are per 1 percentage point.

Step 3 extends this module with the IV solver, payoff and POP calculators.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.special import ndtr

_SQRT_2PI = np.sqrt(2.0 * np.pi)


def _pdf(x: NDArray) -> NDArray:
    return np.exp(-0.5 * x * x) / _SQRT_2PI


def _d1_d2(s, k, t, r, q, sigma):
    vol_t = sigma * np.sqrt(t)
    d1 = (np.log(s / k) + (r - q + 0.5 * sigma * sigma) * t) / vol_t
    return d1, d1 - vol_t


def price(s: ArrayLike, k: ArrayLike, t: ArrayLike, r: ArrayLike, sigma: ArrayLike,
          is_call: ArrayLike, q: ArrayLike = 0.0) -> NDArray:
    s, k, t, r, q, sigma = map(np.asarray, (s, k, t, r, q, sigma))
    is_call = np.asarray(is_call, dtype=bool)
    d1, d2 = _d1_d2(s, k, t, r, q, sigma)
    df_q, df_r = np.exp(-q * t), np.exp(-r * t)
    call = s * df_q * ndtr(d1) - k * df_r * ndtr(d2)
    put = k * df_r * ndtr(-d2) - s * df_q * ndtr(-d1)
    return np.where(is_call, call, put)


def greeks(s: ArrayLike, k: ArrayLike, t: ArrayLike, r: ArrayLike, sigma: ArrayLike,
           is_call: ArrayLike, q: ArrayLike = 0.0) -> dict[str, NDArray]:
    s, k, t, r, q, sigma = map(np.asarray, (s, k, t, r, q, sigma))
    is_call = np.asarray(is_call, dtype=bool)
    d1, d2 = _d1_d2(s, k, t, r, q, sigma)
    df_q, df_r = np.exp(-q * t), np.exp(-r * t)
    sqrt_t = np.sqrt(t)
    pdf_d1 = _pdf(d1)

    delta = np.where(is_call, df_q * ndtr(d1), -df_q * ndtr(-d1))
    gamma = df_q * pdf_d1 / (s * sigma * sqrt_t)
    vega = s * df_q * pdf_d1 * sqrt_t / 100.0
    common = -(s * df_q * pdf_d1 * sigma) / (2.0 * sqrt_t)
    theta_call = common - r * k * df_r * ndtr(d2) + q * s * df_q * ndtr(d1)
    theta_put = common + r * k * df_r * ndtr(-d2) - q * s * df_q * ndtr(-d1)
    theta = np.where(is_call, theta_call, theta_put) / 365.0
    rho = np.where(is_call, k * t * df_r * ndtr(d2), -k * t * df_r * ndtr(-d2)) / 100.0
    return {"delta": delta, "gamma": gamma, "theta": theta, "vega": vega, "rho": rho}
