"""BSM pricing and Greeks against textbook reference values, parity and finite differences."""

import numpy as np
import pytest

from app.quant import bsm

# --------------------------------------------------------------------------- reference values


def test_hull_example_call_and_put():
    # Hull, Options Futures & Other Derivatives, Example 15.6: S=42 K=40 r=10% sigma=20% T=0.5
    c, p = bsm.price(42, 40, 0.5, 0.10, 0.20, [True, False])
    assert c == pytest.approx(4.7594, abs=1e-4)
    assert p == pytest.approx(0.8086, abs=1e-4)


def test_hull_greeks_example():
    # Hull, Ch. 19 running example: S=49 K=50 r=5% sigma=20% T=20 weeks (0.3846 y).
    s, k, t, r, v = 49.0, 50.0, 0.3846, 0.05, 0.20
    assert bsm.price(s, k, t, r, v, True) == pytest.approx(2.4005, abs=1e-4)
    g = bsm.greeks(s, k, t, r, v, True)
    assert g["delta"] == pytest.approx(0.522, abs=1e-3)
    assert g["gamma"] == pytest.approx(0.066, abs=1e-3)
    assert g["theta"] * 365 == pytest.approx(-4.31, abs=0.01)  # annual theta
    assert g["vega"] * 100 == pytest.approx(12.1, abs=0.05)  # per 1.00 vol
    assert g["rho"] * 100 == pytest.approx(8.91, abs=0.01)


def test_haug_merton_put_with_dividend_yield():
    # Haug, Complete Guide to Option Pricing Formulas, 1.1.4: S=100 K=95 T=0.5 r=10% q=5% v=20%
    assert bsm.price(100, 95, 0.5, 0.10, 0.20, False, q=0.05) == pytest.approx(2.4648, abs=1e-4)


# --------------------------------------------------------------------------- parity / bounds

RNG = np.random.default_rng(7)
N = 2000
S = RNG.uniform(500, 90000, N)
K = S * RNG.uniform(0.7, 1.3, N)
T = RNG.uniform(1 / 365 / 24, 1.0, N)
R = RNG.uniform(0.0, 0.12, N)
Q = RNG.uniform(0.0, 0.03, N)
V = RNG.uniform(0.05, 0.9, N)


def test_put_call_parity_vectorised():
    c = bsm.price(S, K, T, R, V, True, Q)
    p = bsm.price(S, K, T, R, V, False, Q)
    rhs = S * np.exp(-Q * T) - K * np.exp(-R * T)
    np.testing.assert_allclose(c - p, rhs, rtol=0, atol=1e-8 * S.max())


def test_greek_parity_relations():
    gc = bsm.greeks(S, K, T, R, V, True, Q)
    gp = bsm.greeks(S, K, T, R, V, False, Q)
    np.testing.assert_allclose(gc["delta"] - gp["delta"], np.exp(-Q * T), atol=1e-12)
    np.testing.assert_allclose(gc["gamma"], gp["gamma"], rtol=1e-12)
    np.testing.assert_allclose(gc["vega"], gp["vega"], rtol=1e-12)
    # d(C - P)/dr = K T e^-rT
    np.testing.assert_allclose((gc["rho"] - gp["rho"]) * 100, K * T * np.exp(-R * T), rtol=1e-9)


def test_prices_within_no_arbitrage_bounds():
    c = bsm.price(S, K, T, R, V, True, Q)
    p = bsm.price(S, K, T, R, V, False, Q)
    sq, kr = S * np.exp(-Q * T), K * np.exp(-R * T)
    assert np.all(c >= np.maximum(sq - kr, 0) - 1e-9) and np.all(c <= sq + 1e-9)
    assert np.all(p >= np.maximum(kr - sq, 0) - 1e-9) and np.all(p <= kr + 1e-9)


# --------------------------------------------------------------------------- finite differences


@pytest.mark.parametrize("is_call", [True, False])
def test_greeks_match_finite_differences(is_call):
    s, k, t, r, q, v = 26150.0, 26200.0, 9 / 365, 0.10, 0.012, 0.13
    g = bsm.greeks(s, k, t, r, v, is_call, q)

    def px(**kw):
        a = {"s": s, "k": k, "t": t, "r": r, "sigma": v, "is_call": is_call, "q": q} | kw
        return float(bsm.price(**a))

    hs, hv, ht, hr = 0.5, 1e-4, 1e-6, 1e-5
    assert g["delta"] == pytest.approx((px(s=s + hs) - px(s=s - hs)) / (2 * hs), abs=1e-6)
    assert g["gamma"] == pytest.approx((px(s=s + hs) - 2 * px() + px(s=s - hs)) / hs**2, rel=1e-4)
    assert g["vega"] == pytest.approx((px(sigma=v + hv) - px(sigma=v - hv)) / (2 * hv) / 100, rel=1e-6)
    assert g["rho"] == pytest.approx((px(r=r + hr) - px(r=r - hr)) / (2 * hr) / 100, rel=1e-6)
    # Theta is minus the derivative with respect to time to expiry, per calendar day.
    assert g["theta"] == pytest.approx(-(px(t=t + ht) - px(t=t - ht)) / (2 * ht) / 365, rel=1e-5)


# --------------------------------------------------------------------------- degenerate inputs


def test_expired_options_are_intrinsic_with_step_delta():
    s = np.array([25900.0, 26000.0, 26100.0])
    c = bsm.price(s, 26000, 0.0, 0.1, 0.13, True)
    p = bsm.price(s, 26000, -0.01, 0.1, 0.13, False)
    np.testing.assert_allclose(c, [0, 0, 100])
    np.testing.assert_allclose(p, [100, 0, 0])
    g = bsm.greeks(s, 26000, 0.0, 0.1, 0.13, True)
    np.testing.assert_allclose(g["delta"], [0, 0.5, 1])
    for name in ("gamma", "theta", "vega", "rho"):
        np.testing.assert_allclose(g[name], 0)


def test_zero_vol_is_discounted_forward_intrinsic_and_continuous():
    s, k, t, r, q = 100.0, 95.0, 0.5, 0.10, 0.02
    flat = float(bsm.price(s, k, t, r, 0.0, True, q))
    assert flat == pytest.approx(s * np.exp(-q * t) - k * np.exp(-r * t))
    assert float(bsm.price(s, k, t, r, 1e-6, True, q)) == pytest.approx(flat, abs=1e-9)
    g0, g1 = bsm.greeks(s, k, t, r, 0.0, True, q), bsm.greeks(s, k, t, r, 1e-6, True, q)
    for name in ("delta", "theta", "rho"):
        assert g0[name] == pytest.approx(float(g1[name]), abs=1e-9)


def test_zero_spot_does_not_warn_or_nan():
    with np.errstate(all="raise"):
        c, p = bsm.price(0.0, 100.0, 0.5, 0.1, 0.2, [True, False])
    assert c == 0 and p == pytest.approx(100 * np.exp(-0.05))


def test_broadcasting_shapes():
    out = bsm.price(np.full((3, 1), 100.0), np.array([90.0, 100.0, 110.0]), 0.25, 0.1, 0.2, True)
    assert out.shape == (3, 3)
    assert bsm.greeks(100.0, [90.0, 100.0], 0.25, 0.1, 0.2, [True, False])["delta"].shape == (2,)
