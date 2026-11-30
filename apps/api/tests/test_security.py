import time
from typing import Annotated

import jwt
import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.core.entitlements import Feature, Tier, clamp_chain_strikes
from app.core.security import Principal, require_pro
from app.routers.account import router as account_router

OiUser = Annotated[Principal, Depends(require_pro(Feature.OI_ANALYTICS))]

SECRET = "test-secret-at-least-32-bytes-long-xx"


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("AUTH_SECRET", SECRET)


def make_token(tier="FREE", *, secret=SECRET, exp_in=3600, tier_exp=None, aud="niftylens-api", iss="niftylens-web", **extra):
    now = int(time.time())
    claims = {"sub": "user_1", "email": "a@b.in", "tier": tier, "emailVerified": True, "iat": now, "exp": now + exp_in, "aud": aud, "iss": iss, **extra}
    if tier_exp is not None:
        claims["tierExp"] = tier_exp
    return jwt.encode(claims, secret, algorithm="HS256")


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(account_router)

    @app.get("/oi")
    async def oi(user: OiUser):
        return {"tier": user.effective_tier.value}

    return TestClient(app)


def test_missing_token_is_401(client):
    assert client.get("/api/v1/me").status_code == 401


def test_bearer_and_cookie_both_work(client):
    token = make_token()
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"}).json()["tier"] == "FREE"
    client.cookies.set("authjs.session-token", token)
    assert client.get("/api/v1/me").json()["limits"]["chain_strikes_each_side"] == 5


def test_secure_cookie_name(client):
    client.cookies.set("__Secure-authjs.session-token", make_token("PRO_ANNUAL", tier_exp=int(time.time()) + 999))
    assert client.get("/api/v1/me").json()["isPro"] is True


@pytest.mark.parametrize(
    "token",
    [
        make_token(secret="wrong-secret-wrong-secret-wrong-secret"),
        make_token(exp_in=-10),
        make_token(aud="someone-else"),
        make_token(iss="evil"),
    ],
)
def test_bad_tokens_are_401(client, token):
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_alg_none_rejected(client):
    now = int(time.time())
    token = jwt.encode({"sub": "x", "tier": "ADMIN", "exp": now + 60, "aud": "niftylens-api", "iss": "niftylens-web"}, None, algorithm="none")
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_free_user_gets_403_on_pro_endpoint(client):
    r = client.get("/oi", headers={"Authorization": f"Bearer {make_token('FREE')}"})
    assert r.status_code == 403
    assert r.json()["detail"]["code"] == "PRO_REQUIRED"
    assert r.json()["detail"]["feature"] == "oiAnalytics"
    assert client.get("/api/v1/pro/ping", headers={"Authorization": f"Bearer {make_token('FREE')}"}).status_code == 403


@pytest.mark.parametrize("tier", ["PRO_MONTHLY", "PRO_ANNUAL", "ADMIN"])
def test_pro_tiers_pass(client, tier):
    token = make_token(tier, tier_exp=int(time.time()) + 3600)
    assert client.get("/oi", headers={"Authorization": f"Bearer {token}"}).status_code == 200


def test_lapsed_paid_tier_is_treated_as_free(client):
    token = make_token("PRO_MONTHLY", tier_exp=int(time.time()) - 5)
    assert client.get("/oi", headers={"Authorization": f"Bearer {token}"}).status_code == 403
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"}).json()["tier"] == "FREE"


def test_unknown_tier_claim_falls_back_to_free(client):
    assert client.get("/oi", headers={"Authorization": f"Bearer {make_token('SUPERUSER')}"}).status_code == 403


def test_clamp_chain_strikes():
    assert clamp_chain_strikes(Tier.FREE, None) == 5
    assert clamp_chain_strikes(Tier.FREE, 20) == 5
    assert clamp_chain_strikes(Tier.FREE, 3) == 3
    assert clamp_chain_strikes(Tier.PRO_MONTHLY, 20) == 20
    assert clamp_chain_strikes(Tier.PRO_ANNUAL, None) is None
