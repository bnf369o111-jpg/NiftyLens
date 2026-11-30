"""Verifies the NiftyLens session JWT issued by Auth.js in apps/web.

The web app signs its session cookie as an HS256 JWT with AUTH_SECRET (see apps/web/lib/session-jwt.ts).
Requests reach FastAPI either through the Next.js rewrite (cookie forwarded) or directly with
`Authorization: Bearer <same token>`.
"""

from __future__ import annotations

import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, status

from app.config import get_settings
from app.core.entitlements import Feature, Tier, has_feature, is_pro

JWT_ISSUER = "niftylens-web"
JWT_AUDIENCE = "niftylens-api"
JWT_ALGORITHMS = ["HS256"]
SESSION_COOKIES = ("__Secure-authjs.session-token", "authjs.session-token")
PAID_TIERS = frozenset({Tier.PRO_MONTHLY, Tier.PRO_ANNUAL})


@dataclass(frozen=True)
class Principal:
    id: str
    email: str | None
    name: str | None
    tier: Tier
    email_verified: bool
    tier_exp: int | None

    @property
    def effective_tier(self) -> Tier:
        """Paid tiers lapse at tierExp even if the browser hasn't refreshed its cookie yet."""
        if self.tier in PAID_TIERS and self.tier_exp is not None and self.tier_exp < time.time():
            return Tier.FREE
        return self.tier

    @property
    def is_pro(self) -> bool:
        return is_pro(self.effective_tier)


def _secret() -> str:
    secret = os.environ.get("AUTH_SECRET") or get_settings().auth_secret
    if not secret:
        raise RuntimeError("AUTH_SECRET must be set (same value as apps/web)")
    return secret


def _token_from_request(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip() or None
    for name in SESSION_COOKIES:
        if value := request.cookies.get(name):
            return value
    return None


def decode_session_token(token: str) -> Principal:
    payload = jwt.decode(
        token,
        _secret(),
        algorithms=JWT_ALGORITHMS,
        audience=JWT_AUDIENCE,
        issuer=JWT_ISSUER,
        options={"require": ["exp", "sub", "iss", "aud"]},
    )
    try:
        tier = Tier(payload.get("tier", "FREE"))
    except ValueError:
        tier = Tier.FREE
    tier_exp = payload.get("tierExp")
    return Principal(
        id=str(payload["sub"]),
        email=payload.get("email"),
        name=payload.get("name"),
        tier=tier,
        email_verified=bool(payload.get("emailVerified", False)),
        tier_exp=int(tier_exp) if isinstance(tier_exp, (int, float)) else None,
    )


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_401_UNAUTHORIZED, detail=detail, headers={"WWW-Authenticate": "Bearer"})


def principal_from_cookies(cookies: dict[str, str]) -> Principal | None:
    """For WebSockets, which can't use the Request-based dependencies."""
    for name in SESSION_COOKIES:
        if token := cookies.get(name):
            try:
                return decode_session_token(token)
            except jwt.PyJWTError:
                return None
    return None


async def get_optional_user(request: Request) -> Principal | None:
    token = _token_from_request(request)
    if not token:
        return None
    try:
        return decode_session_token(token)
    except jwt.PyJWTError:
        return None


async def get_current_user(request: Request) -> Principal:
    token = _token_from_request(request)
    if not token:
        raise _unauthorized("not_authenticated")
    try:
        return decode_session_token(token)
    except jwt.ExpiredSignatureError as exc:
        raise _unauthorized("session_expired") from exc
    except jwt.PyJWTError as exc:
        raise _unauthorized("invalid_session") from exc


CurrentUser = Annotated[Principal, Depends(get_current_user)]
OptionalUser = Annotated[Principal | None, Depends(get_optional_user)]


def pro_required_error(feature: Feature | None) -> HTTPException:
    return HTTPException(
        status.HTTP_403_FORBIDDEN,
        detail={
            "code": "PRO_REQUIRED",
            "feature": feature.value if feature else None,
            "message": "This feature is part of NiftyLens Pro.",
            "upgradeUrl": "/pricing",
        },
    )


def require_pro(feature: Feature | None = None) -> Callable[..., Principal]:
    """Dependency factory: `Depends(require_pro(Feature.OI_ANALYTICS))` returns 403 for non-Pro users."""

    async def dependency(user: CurrentUser) -> Principal:
        if feature is not None and not has_feature(user.effective_tier, feature):
            raise pro_required_error(feature)
        if feature is None and not user.is_pro:
            raise pro_required_error(None)
        return user

    return dependency


ProUser = Annotated[Principal, Depends(require_pro())]
"""Any Pro feature: `async def handler(user: ProUser)`. For a specific feature, alias
`Annotated[Principal, Depends(require_pro(Feature.X))]` at module level."""


async def require_admin(user: CurrentUser) -> Principal:
    if user.tier != Tier.ADMIN:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail={"code": "ADMIN_REQUIRED"})
    return user
