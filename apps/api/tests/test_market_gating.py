"""Tier gating on the real market endpoints (mock provider)."""

import time

import jwt
import pytest
from fastapi.testclient import TestClient

SECRET = "test-secret-at-least-32-bytes-long-xx"


def token(tier: str) -> str:
    now = int(time.time())
    claims = {"sub": "u1", "tier": tier, "iat": now, "exp": now + 600, "aud": "niftylens-api", "iss": "niftylens-web"}
    if tier in ("PRO_MONTHLY", "PRO_ANNUAL"):
        claims["tierExp"] = now + 86400
    return jwt.encode(claims, SECRET, algorithm="HS256")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("AUTH_SECRET", SECRET)
    from app.main import app

    with TestClient(app) as c:
        yield c


def test_anonymous_chain_is_capped_and_greeks_hidden(client):
    chain = client.get("/api/v1/chain/NIFTY", params={"strikes": 20}).json()
    assert len(chain["rows"]) == 11  # ATM ± 5
    assert chain["access"] == {"tier": "FREE", "strikes_each_side_cap": 5, "greeks_hidden": True}
    row = chain["rows"][0]
    assert row["ce"]["delta"] is None and row["pe"]["vega"] is None
    assert row["ce"]["iv"] > 0 and row["ce"]["oi"] >= 0


def test_free_user_without_strikes_param_is_capped(client):
    chain = client.get("/api/v1/chain/NIFTY", headers={"Authorization": f"Bearer {token('FREE')}"}).json()
    assert len(chain["rows"]) == 11


def test_pro_chain_has_all_requested_strikes_and_greeks(client):
    chain = client.get(
        "/api/v1/chain/NIFTY", params={"strikes": 20}, headers={"Authorization": f"Bearer {token('PRO_ANNUAL')}"}
    ).json()
    assert len(chain["rows"]) == 41
    assert chain["access"]["greeks_hidden"] is False
    assert chain["rows"][0]["ce"]["delta"] is not None


def test_pcr_history_is_pro_only(client):
    assert client.get("/api/v1/pcr-history/NIFTY").status_code == 401
    r = client.get("/api/v1/pcr-history/NIFTY", headers={"Authorization": f"Bearer {token('FREE')}"})
    assert r.status_code == 403 and r.json()["detail"]["code"] == "PRO_REQUIRED"
    r = client.get("/api/v1/pcr-history/NIFTY", headers={"Authorization": f"Bearer {token('PRO_MONTHLY')}"})
    assert r.status_code == 200


def test_websocket_chain_gated_by_cookie(client):
    with client.websocket_connect("/api/v1/ws/chain/NIFTY?strikes=20") as ws:
        assert len(ws.receive_json()["rows"]) == 11
    client.cookies.set("authjs.session-token", token("ADMIN"))
    with client.websocket_connect("/api/v1/ws/chain/NIFTY?strikes=20") as ws:
        assert len(ws.receive_json()["rows"]) == 41
