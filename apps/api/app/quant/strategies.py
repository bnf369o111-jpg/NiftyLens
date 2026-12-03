"""Pre-built strategy templates, expressed as legs relative to the ATM strike.

Widths are in strike steps (NIFTY step 50: `wing=2` means 100 points away). The
defaults are GUESSES at sensible starting points; the Strategy Builder lets the user
move every strike afterwards.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

import numpy as np


class Template(StrEnum):
    LONG_STRADDLE = "long_straddle"
    SHORT_STRADDLE = "short_straddle"
    LONG_STRANGLE = "long_strangle"
    SHORT_STRANGLE = "short_strangle"
    IRON_CONDOR = "iron_condor"
    IRON_BUTTERFLY = "iron_butterfly"
    BULL_CALL_SPREAD = "bull_call_spread"
    BEAR_PUT_SPREAD = "bear_put_spread"
    CALL_RATIO_SPREAD = "call_ratio_spread"
    PUT_RATIO_SPREAD = "put_ratio_spread"
    CALL_CALENDAR = "call_calendar"
    PUT_CALENDAR = "put_calendar"


@dataclass(frozen=True)
class LegSpec:
    """offset: strike steps from ATM. far: True for the later expiry of a calendar."""

    is_call: bool
    side: int
    offset: int
    ratio: int = 1
    far: bool = False


@dataclass(frozen=True)
class TemplateInfo:
    id: Template
    name: str
    view: str  # "bullish" | "bearish" | "neutral" | "volatile"
    legs: tuple[LegSpec, ...]

    @property
    def leg_count(self) -> int:
        return len(self.legs)

    @property
    def needs_two_expiries(self) -> bool:
        return any(lg.far for lg in self.legs)


CE, PE, BUY, SELL = True, False, 1, -1

TEMPLATES: dict[Template, TemplateInfo] = {t.id: t for t in [
    TemplateInfo(Template.LONG_STRADDLE, "Long Straddle", "volatile",
                 (LegSpec(CE, BUY, 0), LegSpec(PE, BUY, 0))),
    TemplateInfo(Template.SHORT_STRADDLE, "Short Straddle", "neutral",
                 (LegSpec(CE, SELL, 0), LegSpec(PE, SELL, 0))),
    TemplateInfo(Template.LONG_STRANGLE, "Long Strangle", "volatile",
                 (LegSpec(CE, BUY, 2), LegSpec(PE, BUY, -2))),
    TemplateInfo(Template.SHORT_STRANGLE, "Short Strangle", "neutral",
                 (LegSpec(CE, SELL, 2), LegSpec(PE, SELL, -2))),
    TemplateInfo(Template.IRON_CONDOR, "Iron Condor", "neutral",
                 (LegSpec(PE, BUY, -4), LegSpec(PE, SELL, -2),
                  LegSpec(CE, SELL, 2), LegSpec(CE, BUY, 4))),
    TemplateInfo(Template.IRON_BUTTERFLY, "Iron Butterfly", "neutral",
                 (LegSpec(PE, BUY, -4), LegSpec(PE, SELL, 0),
                  LegSpec(CE, SELL, 0), LegSpec(CE, BUY, 4))),
    TemplateInfo(Template.BULL_CALL_SPREAD, "Bull Call Spread", "bullish",
                 (LegSpec(CE, BUY, 0), LegSpec(CE, SELL, 2))),
    TemplateInfo(Template.BEAR_PUT_SPREAD, "Bear Put Spread", "bearish",
                 (LegSpec(PE, BUY, 0), LegSpec(PE, SELL, -2))),
    TemplateInfo(Template.CALL_RATIO_SPREAD, "Call Ratio Spread (1x2)", "neutral",
                 (LegSpec(CE, BUY, 0), LegSpec(CE, SELL, 2, ratio=2))),
    TemplateInfo(Template.PUT_RATIO_SPREAD, "Put Ratio Spread (1x2)", "neutral",
                 (LegSpec(PE, BUY, 0), LegSpec(PE, SELL, -2, ratio=2))),
    TemplateInfo(Template.CALL_CALENDAR, "Call Calendar Spread", "neutral",
                 (LegSpec(CE, SELL, 0), LegSpec(CE, BUY, 0, far=True))),
    TemplateInfo(Template.PUT_CALENDAR, "Put Calendar Spread", "neutral",
                 (LegSpec(PE, SELL, 0), LegSpec(PE, BUY, 0, far=True))),
]}


@dataclass(frozen=True)
class ResolvedLeg:
    is_call: bool
    side: int
    strike: float
    lots: int
    far: bool


def resolve(template: Template, strikes: np.ndarray | list[float], spot: float,
            lots: int = 1) -> list[ResolvedLeg]:
    """Map a template onto a listed strike ladder (ascending), centred on the strike
    nearest to spot. Offsets past either end of the ladder clamp to the last strike."""
    ladder = np.asarray(sorted(strikes), dtype=float)
    if ladder.size == 0:
        raise ValueError("no strikes listed")
    atm = int(np.argmin(np.abs(ladder - spot)))
    out = []
    for spec in TEMPLATES[template].legs:
        i = min(max(atm + spec.offset, 0), ladder.size - 1)
        out.append(ResolvedLeg(spec.is_call, spec.side, float(ladder[i]), lots * spec.ratio,
                               spec.far))
    return out
