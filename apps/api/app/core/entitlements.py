"""Mirror of apps/web/lib/plans.ts entitlements. Keep the two in sync."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum


class Tier(str, Enum):
    FREE = "FREE"
    PRO_MONTHLY = "PRO_MONTHLY"
    PRO_ANNUAL = "PRO_ANNUAL"
    ADMIN = "ADMIN"


PRO_TIERS = frozenset({Tier.PRO_MONTHLY, Tier.PRO_ANNUAL, Tier.ADMIN})


class Feature(str, Enum):
    FULL_OPTION_CHAIN = "fullOptionChain"
    UNLIMITED_LEGS = "unlimitedLegs"
    WHAT_IF_SLIDERS = "whatIfSliders"
    OI_ANALYTICS = "oiAnalytics"
    VOLATILITY_ANALYTICS = "volatilityAnalytics"
    UNLIMITED_PORTFOLIOS = "unlimitedPortfolios"


@dataclass(frozen=True)
class Limits:
    chain_strikes_each_side: int | None
    max_strategy_legs: int | None
    max_draft_portfolios: int | None


FREE_LIMITS = Limits(chain_strikes_each_side=5, max_strategy_legs=2, max_draft_portfolios=1)
PRO_LIMITS = Limits(chain_strikes_each_side=None, max_strategy_legs=None, max_draft_portfolios=None)


def is_pro(tier: Tier | None) -> bool:
    return tier in PRO_TIERS


def has_feature(tier: Tier | None, feature: Feature) -> bool:  # all gated features are Pro today
    return is_pro(tier)


def limits_for(tier: Tier | None) -> Limits:
    return PRO_LIMITS if is_pro(tier) else FREE_LIMITS


def clamp_chain_strikes(tier: Tier | None, requested: int | None) -> int | None:
    """Strikes each side of ATM a user may see. None means all strikes."""
    cap = limits_for(tier).chain_strikes_each_side
    if cap is None:
        return requested
    return cap if requested is None else min(requested, cap)
