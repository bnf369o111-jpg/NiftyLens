from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter

from app.core.entitlements import Feature, has_feature, limits_for
from app.core.security import CurrentUser, ProUser

router = APIRouter(prefix="/api/v1", tags=["account"])


@router.get("/me")
async def me(user: CurrentUser) -> dict:
    tier = user.effective_tier
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "tier": tier.value,
        "isPro": user.is_pro,
        "tierExp": user.tier_exp,
        "limits": asdict(limits_for(tier)),
        "features": {f.value: has_feature(tier, f) for f in Feature},
    }


@router.get("/pro/ping")
async def pro_ping(user: ProUser) -> dict:
    """Cheap endpoint to check Pro gating end to end."""
    return {"ok": True, "tier": user.effective_tier.value}
