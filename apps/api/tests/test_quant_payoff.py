"""Strategy payoff analytics checked against closed-form results for standard strategies."""

import math

import numpy as np
import pytest

from app.quant import bsm
from app.quant.payoff import Leg, analyze, lognormal_cdf, position_pnl
from app.quant.strategies import TEMPLATES, Template, resolve

SPOT, R, Q, LOT = 26150.0, 0.10, 0.012, 65
T = 7 / 365
VOL = 0.13


def leg(call, strike, side, entry, lots=1, iv=VOL, t=T):
    return Leg(is_call=call, strike=strike, side=side, lots=lots, lot_size=LOT, entry_price=entry,
               iv=iv, t=t)


def fair(call, strike, t=T, iv=VOL):
    return float(bsm.price(SPOT, strike, t, R, iv, call, Q))


def prob_above(x, sigma=VOL, t=T):
    return 1.0 - float(lognormal_cdf(x, SPOT, t, R, Q, sigma))


# --------------------------------------------------------------------------- closed forms


def test_bull_call_spread():
    a = analyze([leg(True, 26100, 1, 180.0), leg(True, 26300, -1, 90.0)], SPOT, R, Q,
                pop_sigma=VOL)
    debit = 90.0
    assert a.net_premium == pytest.approx(debit * LOT)
    assert a.max_profit == pytest.approx((200 - debit) * LOT)
    assert a.max_loss == pytest.approx(-debit * LOT)
    assert a.breakevens == [pytest.approx(26190.0)]
    assert a.reward_to_risk == pytest.approx(110 / 90)
    assert a.pop == pytest.approx(prob_above(26190.0), abs=1e-12)
    assert a.extremes_exact


def test_bear_put_spread():
    a = analyze([leg(False, 26200, 1, 150.0), leg(False, 26000, -1, 70.0)], SPOT, R, Q,
                pop_sigma=VOL)
    assert a.max_profit == pytest.approx((200 - 80) * LOT)
    assert a.max_loss == pytest.approx(-80 * LOT)
    assert a.breakevens == [pytest.approx(26120.0)]
    assert a.pop == pytest.approx(1 - prob_above(26120.0), abs=1e-12)


def test_short_straddle_unlimited_loss():
    a = analyze([leg(True, 26150, -1, 160.0), leg(False, 26150, -1, 150.0)], SPOT, R, Q,
                pop_sigma=VOL)
    assert a.max_profit == pytest.approx(310 * LOT)
    assert a.max_loss == -math.inf
    assert a.reward_to_risk is None
    assert a.breakevens == [pytest.approx(25840.0), pytest.approx(26460.0)]
    assert a.pop == pytest.approx(prob_above(25840.0) - prob_above(26460.0), abs=1e-12)


def test_long_strangle_unlimited_profit():
    a = analyze([leg(True, 26300, 1, 60.0), leg(False, 26000, 1, 55.0)], SPOT, R, Q)
    assert a.max_profit == math.inf
    assert a.max_loss == pytest.approx(-115 * LOT)
    assert a.breakevens == [pytest.approx(25885.0), pytest.approx(26415.0)]


def test_long_put_profit_is_capped_at_zero_spot():
    a = analyze([leg(False, 26000, 1, 80.0, lots=2)], SPOT, R, Q)
    assert a.max_profit == pytest.approx((26000 - 80) * 2 * LOT)
    assert a.max_loss == pytest.approx(-80 * 2 * LOT)


def test_iron_condor():
    legs = [leg(False, 25800, 1, 20.0), leg(False, 25950, -1, 45.0),
            leg(True, 26350, -1, 40.0), leg(True, 26500, 1, 18.0)]
    a = analyze(legs, SPOT, R, Q, pop_sigma=VOL)
    credit = 45 + 40 - 20 - 18
    assert a.net_premium == pytest.approx(-credit * LOT)
    assert a.max_profit == pytest.approx(credit * LOT)
    assert a.max_loss == pytest.approx(-(150 - credit) * LOT)
    assert a.breakevens == [pytest.approx(25950 - credit), pytest.approx(26350 + credit)]
    assert a.pop == pytest.approx(prob_above(25950 - credit) - prob_above(26350 + credit), abs=1e-12)


def test_call_ratio_spread_unlimited_upside_loss():
    a = analyze([leg(True, 26150, 1, 160.0), leg(True, 26300, -1, 85.0, lots=2)], SPOT, R, Q)
    assert a.max_loss == -math.inf
    # Net credit 10: profit peaks at the short strike: 150 + 10.
    assert a.max_profit == pytest.approx(160 * LOT)
    assert a.breakevens == [pytest.approx(26460.0)]  # no downside BE: credit kept below 26150


# --------------------------------------------------------------------------- POP vs Monte Carlo


def test_pop_matches_monte_carlo():
    legs = [leg(False, 25800, 1, 20.0), leg(False, 25950, -1, 45.0),
            leg(True, 26350, -1, 40.0), leg(True, 26500, 1, 18.0)]
    a = analyze(legs, SPOT, R, Q, pop_sigma=0.14)
    z = np.random.default_rng(3).standard_normal(400_000)
    st = SPOT * np.exp((R - Q - 0.5 * 0.14**2) * T + 0.14 * math.sqrt(T) * z)
    mc = float((position_pnl(legs, st, T, R, Q) > 0).mean())
    assert a.pop == pytest.approx(mc, abs=3e-3)


# --------------------------------------------------------------------------- T+0 / what-if


def test_t0_curve_at_fair_entry_is_zero_at_spot():
    legs = [leg(True, 26200, 1, fair(True, 26200)), leg(False, 26100, -1, fair(False, 26100))]
    a = analyze(legs, SPOT, R, Q)
    assert a.pnl_at_target == pytest.approx(0.0, abs=1e-6)
    i = int(np.flatnonzero(np.isclose(a.spots, SPOT))[0])
    assert a.target_pnl[i] == pytest.approx(0.0, abs=1e-6)


def test_target_curve_at_expiry_equals_expiry_curve():
    legs = [leg(True, 26200, 1, 100.0), leg(False, 26100, -1, 90.0)]
    a = analyze(legs, SPOT, R, Q, elapsed=10.0)  # clamped to the expiry
    assert a.elapsed == pytest.approx(T)
    np.testing.assert_allclose(a.target_pnl, a.expiry_pnl, atol=1e-9)


def test_iv_shift_and_time_decay_on_long_straddle():
    legs = [leg(True, 26150, 1, fair(True, 26150)), leg(False, 26150, 1, fair(False, 26150))]
    base = analyze(legs, SPOT, R, Q)
    up = analyze(legs, SPOT, R, Q, iv_shift=0.02)
    later = analyze(legs, SPOT, R, Q, elapsed=3 / 365)
    assert up.pnl_at_target > base.pnl_at_target + 0.9 * 2 * base.net_greeks.vega
    assert later.pnl_at_target < 0  # theta bleed
    assert base.net_greeks.vega > 0 and base.net_greeks.theta < 0
    assert abs(base.net_greeks.delta) < 0.15 * LOT


def test_net_greeks_are_quantity_weighted_sums():
    legs = [leg(True, 26200, 1, 100.0, lots=3), leg(False, 26000, -1, 80.0, lots=2, iv=0.15)]
    a = analyze(legs, SPOT, R, Q, target_spot=26300.0)
    gc = bsm.greeks(26300.0, 26200, T, R, VOL, True, Q)
    gp = bsm.greeks(26300.0, 26000, T, R, 0.15, False, Q)
    for name in ("delta", "gamma", "theta", "vega", "rho"):
        want = 3 * LOT * float(gc[name]) - 2 * LOT * float(gp[name])
        assert getattr(a.net_greeks, name) == pytest.approx(want, rel=1e-12)
    assert sum(lv.pnl for lv in a.legs) == pytest.approx(a.pnl_at_target)


def test_delta_matches_pnl_slope():
    legs = [leg(True, 26200, 1, 100.0), leg(False, 26000, -1, 80.0)]
    a = analyze(legs, SPOT, R, Q)
    h = 0.5
    slope = (position_pnl(legs, SPOT + h, 0.0, R, Q) - position_pnl(legs, SPOT - h, 0.0, R, Q)) / (2 * h)
    assert a.net_greeks.delta == pytest.approx(float(slope[0]), rel=1e-6)


# --------------------------------------------------------------------------- calendars


def test_call_calendar_is_finite_and_flagged_approximate():
    near, far = fair(True, 26150), fair(True, 26150, t=35 / 365)
    legs = [leg(True, 26150, -1, near), leg(True, 26150, 1, far, t=35 / 365)]
    a = analyze(legs, SPOT, R, Q)
    debit = (far - near) * LOT
    assert not a.extremes_exact
    assert math.isfinite(a.max_profit) and math.isfinite(a.max_loss)
    assert a.max_loss == pytest.approx(-debit, rel=2e-3)  # both calls ~worthless far below
    assert a.max_profit > 0
    # The peak is at the strike: short leg expires worthless, long leg holds max time value.
    i = int(np.argmax(a.expiry_pnl))
    assert abs(a.spots[i] - 26150) <= 60
    assert a.breakevens[0] < 26150


def test_pop_with_no_breakevens():
    deep_itm = [leg(True, 20000, 1, 6000.0)]  # profitable everywhere above ~26000
    a = analyze(deep_itm, SPOT, R, Q, pop_sigma=VOL)
    assert a.breakevens == [pytest.approx(26000.0)]
    assert a.pop == pytest.approx(prob_above(26000.0), abs=1e-12)


# --------------------------------------------------------------------------- templates


def test_templates_resolve_on_ladder():
    ladder = np.arange(25000, 27300, 50.0)
    ic = resolve(Template.IRON_CONDOR, ladder, SPOT, lots=2)
    assert [(lg.is_call, lg.side, lg.strike, lg.lots) for lg in ic] == [
        (False, 1, 25950.0, 2), (False, -1, 26050.0, 2), (True, -1, 26250.0, 2), (True, 1, 26350.0, 2)]
    ratio = resolve(Template.CALL_RATIO_SPREAD, ladder, SPOT)
    assert [lg.lots for lg in ratio] == [1, 2]
    cal = resolve(Template.CALL_CALENDAR, ladder, SPOT)
    assert [lg.far for lg in cal] == [False, True] and cal[0].strike == cal[1].strike == 26150.0
    # Offsets clamp at the end of the ladder.
    assert resolve(Template.LONG_STRANGLE, ladder, 27240.0)[0].strike == 27250.0


def test_every_template_analyses():
    ladder = np.arange(25000, 27300, 50.0)
    for tid, info in TEMPLATES.items():
        legs = []
        for rl in resolve(tid, ladder, SPOT):
            t = 35 / 365 if rl.far else T
            legs.append(Leg(rl.is_call, rl.strike, rl.side, rl.lots, LOT,
                            fair(rl.is_call, rl.strike, t=t), VOL, t))
        a = analyze(legs, SPOT, R, Q)
        assert 0.0 <= a.pop <= 1.0, info.name
        assert a.pnl_at_target == pytest.approx(0.0, abs=1e-6), info.name
        assert not np.isnan(a.expiry_pnl).any(), info.name


def test_lognormal_cdf_median():
    # Risk-neutral median of S_T is S exp((r - q - sigma^2/2) T).
    med = SPOT * math.exp((R - Q - 0.5 * VOL**2) * T)
    assert float(lognormal_cdf(med, SPOT, T, R, Q, VOL)) == pytest.approx(0.5)
