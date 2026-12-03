"""BSM P&L heatmap: every cell checked against direct BSM, plus axis rules and Trade Repair."""

import itertools
import math

import numpy as np
import pytest

from app.quant import bsm, heatmap
from app.quant.payoff import Leg, analyze

SPOT, R, Q, LOT = 26150.0, 0.10, 0.012, 65
T_DAYS = 6.4
T = T_DAYS / 365
VOL = 0.13


def leg(call, strike, side, entry=None, lots=1, iv=VOL, t=T):
    if entry is None:
        entry = float(bsm.price(SPOT, strike, t, R, iv, call, Q))
    return Leg(is_call=call, strike=strike, side=side, lots=lots, lot_size=LOT,
               entry_price=entry, iv=iv, t=t)


def iron_condor():
    return [leg(False, 25700, 1), leg(False, 25900, -1), leg(True, 26400, -1), leg(True, 26600, 1)]


def test_shape_and_axes():
    hm = heatmap.pnl_heatmap(iron_condor(), SPOT, R, Q)
    assert hm.pnl.shape == (21, hm.days_to_expiry.size)
    assert hm.spot_pcts[0] == pytest.approx(-5) and hm.spot_pcts[-1] == pytest.approx(5)
    assert hm.spot_pcts[10] == 0.0 and hm.spots[10] == SPOT
    # now (6.4 DTE), then whole days 6..0
    assert hm.days_to_expiry.tolist() == pytest.approx([6.4, 6, 5, 4, 3, 2, 1, 0])
    assert hm.days_forward[0] == 0 and hm.days_forward[-1] == pytest.approx(T_DAYS)


def test_every_cell_matches_direct_bsm():
    legs = iron_condor()
    hm = heatmap.pnl_heatmap(legs, SPOT, R, Q, spot_steps=11, iv_shift=0.03)
    for i, s in enumerate(hm.spots):
        for j, fwd in enumerate(hm.days_forward):
            t_rem = max(T - fwd / 365, 0.0)
            want = sum((float(bsm.price(s, lg.strike, t_rem, R, lg.iv + 0.03, lg.is_call, Q))
                        - lg.entry_price) * lg.qty for lg in legs)
            assert hm.pnl[i, j] == pytest.approx(want, abs=1e-6)


def test_expiry_column_is_intrinsic_payoff():
    legs = [leg(True, 26200, 1, entry=120.0), leg(True, 26400, -1, entry=50.0)]
    hm = heatmap.pnl_heatmap(legs, SPOT, R, Q)
    s = hm.spots
    intrinsic = (np.maximum(s - 26200, 0) - 120.0) * LOT - (np.maximum(s - 26400, 0) - 50.0) * LOT
    assert hm.pnl[:, -1] == pytest.approx(intrinsic)
    assert hm.max == pytest.approx((200 - 70) * LOT)  # max profit of the spread at expiry
    assert hm.min == pytest.approx(-70 * LOT)


def test_now_column_at_spot_is_zero_when_entered_at_fair_value():
    hm = heatmap.pnl_heatmap(iron_condor(), SPOT, R, Q)
    assert hm.pnl[10, 0] == pytest.approx(0.0, abs=1e-6)


def test_matches_payoff_analyze_target_curve():
    legs = iron_condor()
    hm = heatmap.pnl_heatmap(legs, SPOT, R, Q)
    a = analyze(legs, SPOT, R, Q, pop_sigma=VOL)
    assert a.pnl_at_target == pytest.approx(hm.pnl[10, 0], abs=1e-6)


def test_theta_and_vega_signs():
    straddle = [leg(True, 26150, 1), leg(False, 26150, 1)]
    flat = heatmap.pnl_heatmap(straddle, SPOT, R, Q)
    row0 = flat.pnl[10]
    assert all(a >= b - 1e-9 for a, b in itertools.pairwise(row0))  # long gamma bleeds
    spike = heatmap.pnl_heatmap(straddle, SPOT, R, Q, iv_shift=0.05)
    crush = heatmap.pnl_heatmap(straddle, SPOT, R, Q, iv_shift=-0.05)
    assert spike.pnl[10, 0] > 0 > crush.pnl[10, 0]
    # IV shift does nothing at expiry: everything is intrinsic.
    assert spike.pnl[:, -1] == pytest.approx(crush.pnl[:, -1])


def test_column_sampling_keeps_now_and_expiry():
    axis = heatmap.dte_axis(44.5, max_columns=10)
    assert axis.size <= 10
    assert axis[0] == 44.5 and axis[1] == 44 and axis[-1] == 0
    assert all(a > b for a, b in itertools.pairwise(axis))
    assert heatmap.dte_axis(3.0).tolist() == [3.0, 2.0, 1.0, 0.0]  # integer DTE not duplicated
    assert heatmap.dte_axis(0.2).tolist() == pytest.approx([0.2, 0.0])


@pytest.mark.parametrize("kw", [{"spot_steps": 20}, {"spot_steps": 1}, {"spot_range_pct": 0},
                                {"max_columns": 1}])
def test_bad_inputs(kw):
    with pytest.raises(ValueError):
        heatmap.pnl_heatmap(iron_condor(), SPOT, R, Q, **kw)


def test_trade_repair_hedge_caps_the_loss():
    short_call = [leg(True, 26200, -1, entry=150.0)]
    hedge = [leg(True, 26500, 1)]  # buy a further OTM call: turns it into a bear call spread
    rep = heatmap.trade_repair(short_call, hedge, SPOT, R, Q, spot_range_pct=10, spot_steps=21)
    assert rep.before.pnl.shape == rep.after.pnl.shape == rep.improvement.shape
    assert rep.improvement == pytest.approx(rep.after.pnl - rep.before.pnl)
    top = -1  # +10% spot
    assert rep.after.pnl[top, -1] > rep.before.pnl[top, -1]  # loss capped on a rally
    assert rep.improvement[0, -1] < 0  # the hedge costs its premium if spot falls
    hedge_cost = hedge[0].entry_price * LOT
    assert rep.improvement[0, -1] == pytest.approx(-hedge_cost)


def test_trade_repair_roll_uses_nearest_expiry_axis():
    current = [leg(False, 26000, -1, t=T)]
    roll = [leg(False, 26000, 1, t=T), leg(False, 25800, -1, t=13.4 / 365)]
    rep = heatmap.trade_repair(current, roll, SPOT, R, Q)
    assert rep.after.days_to_expiry[0] == pytest.approx(T_DAYS)
    assert math.isclose(rep.after.days_to_expiry[-1], 0.0)
