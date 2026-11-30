"""Implied volatility solver: round trips, parity, bounds and hard cases."""

import numpy as np
import pytest

from app.quant import bsm
from app.quant.iv import implied_vol, no_arbitrage_bounds


def test_round_trip_random_grid():
    rng = np.random.default_rng(11)
    n = 5000
    s = rng.uniform(100, 90000, n)
    k = s * rng.uniform(0.8, 1.2, n)
    t = rng.uniform(2 / 365, 1.0, n)
    r, q = 0.10, rng.uniform(0, 0.02, n)
    v = rng.uniform(0.06, 1.2, n)
    call = rng.random(n) < 0.5
    px = bsm.price(s, k, t, r, v, call, q)
    # IV is only recoverable from a quotable premium with some time value: a deep ITM
    # option worth intrinsic to 1e-9 has no vol information (the solver returns NaN).
    lower, _ = no_arbitrage_bounds(s, k, t, r, call, q)
    ok = (px >= 0.01) & (px - lower >= 0.01)
    solved = implied_vol(px[ok], s[ok], k[ok], t[ok], r, call[ok], q[ok])
    assert not np.isnan(solved).any()
    np.testing.assert_allclose(solved, v[ok], atol=1e-6)


def test_nifty_weekly_chain_round_trip():
    s, t, r, q = 26150.0, 2 / 365, 0.10, 0.012
    k = np.arange(25000, 27300, 50.0)
    smile = 0.12 + 0.6 * np.log(k / s) ** 2
    for call in (True, False):
        px = bsm.price(s, k, t, r, smile, call, q)
        mkt = px >= 0.05  # one NSE tick
        np.testing.assert_allclose(implied_vol(px[mkt], s, k[mkt], t, r, call, q), smile[mkt],
                                   atol=1e-6)


def test_call_and_put_at_parity_give_the_same_iv():
    s, k, t, r, q = 59400.0, 59000.0, 30 / 365, 0.10, 0.008
    c = float(bsm.price(s, k, t, r, 0.15, True, q))
    p = c - (s * np.exp(-q * t) - k * np.exp(-r * t))
    ivc, ivp = implied_vol([c, p], s, k, t, r, [True, False], q)
    assert ivc == pytest.approx(0.15, abs=1e-9) and ivp == pytest.approx(0.15, abs=1e-9)


def test_hull_iv_example():
    # Hull 15.11: European call, S=21 K=20 r=10% T=0.25, price 1.875 -> IV ~ 23.5%
    assert implied_vol(1.875, 21, 20, 0.25, 0.10, True) == pytest.approx(0.235, abs=1e-3)


def test_prices_outside_bounds_have_no_iv():
    s, k, t, r = 100.0, 100.0, 0.5, 0.1
    lower = s - k * np.exp(-r * t)  # call lower bound
    out = implied_vol([lower - 0.5, lower, s + 1.0, -1.0, np.nan], s, k, t, r, True)
    assert np.isnan(out).all()


def test_expired_has_no_iv():
    assert np.isnan(implied_vol(5.0, 100, 100, 0.0, 0.1, True))


def test_extreme_vols_solved():
    s, k, t, r = 1000.0, 1000.0, 0.05, 0.1
    for v in (0.01, 3.0, 8.0):
        px = bsm.price(s, k, t, r, v, True)
        assert implied_vol(px, s, k, t, r, True) == pytest.approx(v, rel=1e-7)


def test_shape_preserved():
    px = bsm.price(100.0, np.array([[90.0, 100.0], [105.0, 110.0]]), 0.25, 0.1, 0.25, True)
    assert implied_vol(px, 100.0, np.array([[90.0, 100.0], [105.0, 110.0]]), 0.25, 0.1, True).shape == (2, 2)
