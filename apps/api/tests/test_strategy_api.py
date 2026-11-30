"""Strategy Builder and calculator endpoints, including Free vs Pro gating."""

import time

import jwt
import pytest
from fastapi.testclient import TestClient

SECRET = "test-secret-at-least-32-bytes-long-xx"


def auth(tier: str) -> dict:
    now = int(time.time())
    claims = {"sub": "u1", "tier": tier, "iat": now, "exp": now + 600, "aud": "niftylens-api",
              "iss": "niftylens-web"}
    if tier in ("PRO_MONTHLY", "PRO_ANNUAL"):
        claims["tierExp"] = now + 86400
    return {"Authorization": f"Bearer {jwt.encode(claims, SECRET, algorithm='HS256')}"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("AUTH_SECRET", SECRET)
    from app.main import app

    with TestClient(app) as c:
        yield c


def template(client, name, **kw):
    r = client.post("/api/v1/strategy/template", json={"symbol": "NIFTY", "template": name, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_bsm_and_iv_calculators_round_trip(client):
    opt = {"option_type": "CE", "spot": 42, "strike": 40, "days_to_expiry": 182.5, "iv": 20,
           "risk_free_rate": 10}
    out = client.post("/api/v1/quant/bsm", json=[opt]).json()[0]
    assert out["price"] == pytest.approx(4.7594, abs=1e-4)
    iv = client.post("/api/v1/quant/iv", json=[{**{k: v for k, v in opt.items() if k != "iv"},
                                                 "price": out["price"]}]).json()[0]
    assert iv["iv"] == pytest.approx(20.0, abs=1e-6)
    bad = client.post("/api/v1/quant/iv", json=[{**{k: v for k, v in opt.items() if k != "iv"},
                                                  "price": 50.0}]).json()[0]
    assert bad["iv"] is None


def test_templates_listed(client):
    ids = {t["id"] for t in client.get("/api/v1/strategy/templates").json()}
    assert {"long_straddle", "iron_condor", "call_calendar", "bull_call_spread"} <= ids


def test_free_user_can_analyze_two_legs(client):
    legs = template(client, "bull_call_spread")["legs"]
    r = client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": legs},
                    headers=auth("FREE"))
    assert r.status_code == 200, r.text
    a = r.json()
    m = a["metrics"]
    assert m["premium_type"] == "DEBIT" and not m["max_profit_unlimited"]
    width = (legs[1]["strike"] - legs[0]["strike"]) * a["lot_size"]
    assert m["max_profit"] - m["max_loss"] == pytest.approx(width, abs=0.02)
    assert len(m["breakevens"]) == 1 and 0 < m["pop"] < 100
    assert len(a["payoff"]["spots"]) == len(a["payoff"]["expiry"]) == len(a["payoff"]["target"])
    assert a["legs"][0]["quantity"] == a["lot_size"] and a["legs"][1]["quantity"] == -a["lot_size"]
    assert a["access"] == {"tier": "FREE", "max_legs": 2, "what_if": False}


def test_anonymous_is_treated_as_free(client):
    legs = template(client, "long_straddle")["legs"]
    assert client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": legs}).status_code == 200


def test_free_user_blocked_from_three_plus_legs(client):
    legs = template(client, "iron_condor")["legs"]
    r = client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": legs},
                    headers=auth("FREE"))
    assert r.status_code == 403
    assert r.json()["detail"] == {**r.json()["detail"], "code": "PRO_REQUIRED", "feature": "unlimitedLegs"}


def test_free_user_blocked_from_what_if(client):
    legs = template(client, "long_straddle")["legs"]
    r = client.post("/api/v1/strategy/analyze", headers=auth("FREE"),
                    json={"symbol": "NIFTY", "legs": legs, "what_if": {"iv_shift": 2}})
    assert r.status_code == 403 and r.json()["detail"]["feature"] == "whatIfSliders"


def test_pro_iron_condor_with_what_if(client):
    legs = template(client, "iron_condor", lots=2)["legs"]
    base = client.post("/api/v1/strategy/analyze", headers=auth("PRO_ANNUAL"),
                       json={"symbol": "NIFTY", "legs": legs}).json()
    m = base["metrics"]
    assert m["premium_type"] == "CREDIT" and len(m["breakevens"]) == 2
    assert m["max_profit"] == pytest.approx(-m["net_premium"], abs=0.02)
    assert base["net_greeks"]["theta"] > 0  # short premium earns decay
    assert base["access"]["what_if"] is True

    wi = client.post("/api/v1/strategy/analyze", headers=auth("PRO_ANNUAL"), json={
        "symbol": "NIFTY", "legs": legs,
        "what_if": {"spot_change_pct": 1.0, "days_forward": 1, "iv_shift": 3}}).json()
    assert wi["target"]["spot"] == pytest.approx(base["spot"] * 1.01, abs=0.01)
    assert wi["target"]["days_forward"] == pytest.approx(min(1.0, base["days_to_expiry"]), abs=1e-3)
    # Expiry curve and extremes do not depend on the target date.
    assert wi["metrics"]["max_profit"] == m["max_profit"]


def test_calendar_spans_two_expiries(client):
    t = template(client, "call_calendar")
    assert t["legs"][0]["expiry"] < t["legs"][1]["expiry"]
    a = client.post("/api/v1/strategy/analyze", headers=auth("FREE"),
                    json={"symbol": "NIFTY", "legs": t["legs"]}).json()
    assert a["expiry"] == t["legs"][0]["expiry"]
    assert a["metrics"]["extremes_exact"] is False
    assert a["metrics"]["max_loss"] is not None


def test_entry_price_defaults_to_ltp_and_pnl_starts_near_zero(client):
    legs = template(client, "long_straddle")["legs"]
    for lg in legs:
        lg.pop("entry_price")
        lg.pop("iv")
    a = client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": legs}).json()
    for lg in a["legs"]:
        assert lg["entry_price"] == lg["ltp"]
    # Mock LTPs are BSM prices rounded to the 0.05 tick, so T+0 P&L at spot is ~0.
    assert abs(a["metrics"]["pnl_at_target"]) <= 0.05 * a["lot_size"] * 2


def test_unknown_strike_and_expiry(client):
    legs = template(client, "long_straddle")["legs"]
    bad = [{**legs[0], "strike": legs[0]["strike"] + 1}]
    assert client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": bad}).status_code == 422
    bad = [{**legs[0], "expiry": "2001-01-01"}]
    assert client.post("/api/v1/strategy/analyze", json={"symbol": "NIFTY", "legs": bad}).status_code == 404
