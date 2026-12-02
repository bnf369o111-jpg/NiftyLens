"""BSM P&L heatmap: ₹ P&L of a multi-leg position over a grid of spot moves x days to expiry.

Rows (Y) are spot levels from -range% to +range% around the current spot. Columns (X) are days
left to the position's nearest expiry, from "now" down to 0 (expiry). Every cell is the exact
BSM value of every leg at that spot and date (legs at or past expiry settle at intrinsic),
minus entry, times signed quantity, summed: the same `payoff.position_pnl` the payoff chart uses,
so the heatmap's expiry column equals the expiry payoff line and its "now" column at 0% equals
the T+0 curve at spot.

IV crush/spike is an absolute shift in vol points applied to every leg (0.02 = +2 points), the
same convention as the What-If sliders.

Trade Repair: `trade_repair` grids the current position and the position after a proposed
adjustment (roll, hedge, close a leg via an opposite leg) on the same axes, plus their
difference, so the user sees where the adjustment helps or hurts.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from app.quant.payoff import Leg, position_pnl

DAYS_PER_YEAR = 365.0


@dataclass
class Heatmap:
    spot_pcts: NDArray  # (rows,) percent moves, ascending
    spots: NDArray  # (rows,)
    days_to_expiry: NDArray  # (cols,) days left to the nearest expiry, descending to 0
    days_forward: NDArray  # (cols,) days from now
    pnl: NDArray  # (rows, cols) ₹ for the whole position
    iv_shift: float

    @property
    def min(self) -> float:
        return float(self.pnl.min())

    @property
    def max(self) -> float:
        return float(self.pnl.max())


@dataclass
class RepairResult:
    before: Heatmap
    after: Heatmap
    improvement: NDArray  # after - before, ₹


def spot_axis(spot: float, range_pct: float, steps: int) -> tuple[NDArray, NDArray]:
    if spot <= 0:
        raise ValueError("spot must be positive")
    if not 0 < range_pct < 100:
        raise ValueError("range_pct must be in (0, 100)")
    if steps < 3 or steps % 2 == 0:
        raise ValueError("steps must be odd and >= 3 so the grid includes 0%")
    pcts = np.linspace(-range_pct, range_pct, steps)
    pcts[steps // 2] = 0.0  # exact zero despite float rounding
    return pcts, spot * (1 + pcts / 100.0)


def dte_axis(expiry_days: float, max_columns: int = 15) -> NDArray:
    """Days left: the current (fractional) DTE first, then whole days down to 0.

    With more whole days than fit, whole days are sampled evenly, always keeping the first
    and 0 (expiry)."""
    if expiry_days < 0:
        raise ValueError("position has already expired")
    if max_columns < 2:
        raise ValueError("max_columns must be >= 2")
    whole = np.arange(math.floor(expiry_days), -1, -1, dtype=float)
    if whole.size and math.isclose(whole[0], expiry_days, abs_tol=1e-9):
        whole = whole[1:]
    room = max_columns - 1
    if whole.size > room:
        idx = np.unique(np.round(np.linspace(0, whole.size - 1, room)).astype(int))
        whole = whole[idx]
    return np.concatenate([[expiry_days], whole])


def pnl_grid(legs: list[Leg], spots: NDArray, days_forward: NDArray, r: float,
             q: float = 0.0, iv_shift: float = 0.0) -> NDArray:
    """(len(spots), len(days_forward)) matrix of total ₹ P&L."""
    cols = [position_pnl(legs, spots, d / DAYS_PER_YEAR, r, q, iv_shift) for d in days_forward]
    return np.column_stack(cols)


def _expiry_days(legs: list[Leg]) -> float:
    if not legs:
        raise ValueError("at least one leg is required")
    return min(lg.t for lg in legs) * DAYS_PER_YEAR


def pnl_heatmap(legs: list[Leg], spot: float, r: float, q: float = 0.0, *,
                spot_range_pct: float = 5.0, spot_steps: int = 21, max_columns: int = 15,
                iv_shift: float = 0.0, expiry_days: float | None = None) -> Heatmap:
    """Spot (-range%..+range%) x DTE (now..expiry) P&L matrix.

    `expiry_days` pins the DTE axis (Trade Repair uses it so both grids line up); by default it
    is the nearest leg expiry."""
    pcts, spots = spot_axis(spot, spot_range_pct, spot_steps)
    horizon = _expiry_days(legs) if expiry_days is None else expiry_days
    dte = dte_axis(horizon, max_columns)
    fwd = horizon - dte
    return Heatmap(spot_pcts=pcts, spots=spots, days_to_expiry=dte, days_forward=fwd,
                   pnl=pnl_grid(legs, spots, fwd, r, q, iv_shift), iv_shift=iv_shift)


def trade_repair(current: list[Leg], adjustment: list[Leg], spot: float, r: float,
                 q: float = 0.0, **kwargs) -> RepairResult:
    """Before/after heatmaps for an adjustment. `adjustment` legs are added to `current`
    (close a leg by adding the opposite side at today's price). The DTE axis runs to the
    nearest expiry across both sets of legs."""
    if not adjustment:
        raise ValueError("adjustment needs at least one leg")
    horizon = _expiry_days(current + adjustment)
    before = pnl_heatmap(current, spot, r, q, expiry_days=horizon, **kwargs)
    after = pnl_heatmap(current + adjustment, spot, r, q, expiry_days=horizon, **kwargs)
    return RepairResult(before=before, after=after, improvement=after.pnl - before.pnl)
