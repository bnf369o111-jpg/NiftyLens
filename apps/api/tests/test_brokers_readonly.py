"""Read-only guarantees, credential hygiene, session expiry, bhavcopy fallback and the API."""

import inspect
import logging
import re
import time
from datetime import date, datetime, timedelta

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from app.brokers import angelone, upstox
from app.brokers.angelone import AngelOneReadAdapter
from app.brokers.base import BrokerReadAdapter, ReadOnlyHttp, ReadOnlyViolation, TickSubscription
from app.brokers.bhavcopy import BhavcopyFallbackAdapter, BhavcopyStore, EodInputs, parse_udiff
from app.brokers.models import BrokerId, FeedKind, SessionState, SessionStatus
from app.brokers.sessions import (
    BrokerSession,
    RedactingFilter,
    SessionStore,
    redact,
    session_expiry,
)
from app.brokers.upstox import UpstoxReadAdapter
from app.market import calendar as cal
from app.quant import bsm

pytestmark = pytest.mark.anyio
IST = cal.IST
ORDER_WORDS = re.compile(r"place|modify|cancel|exit|convert|gtt|basket|squareoff|square_off",
                         re.IGNORECASE)


# --------------------------------------------------------------------------- read-only

@pytest.mark.parametrize("adapter_cls", [UpstoxReadAdapter, AngelOneReadAdapter,
                                         BhavcopyFallbackAdapter, BrokerReadAdapter])
def test_no_order_methods(adapter_cls):
    names = [n for n, _ in inspect.getmembers(adapter_cls, callable) if not n.startswith("__")]
    assert not [n for n in names if ORDER_WORDS.search(n)]
    assert not [n for n in names if re.search(r"order", n, re.IGNORECASE)]


@pytest.mark.parametrize("allow", [upstox.READ_ALLOWLIST, angelone.READ_ALLOWLIST])
def test_allowlists_have_no_order_write_endpoints(allow):
    for method, path in allow:
        assert not ORDER_WORDS.search(path), path
        if "/order" in path.lower():  # tradebook/positions live under /order/ but are GET reads
            assert method == "GET", path
            assert re.search(r"trade|position", path, re.IGNORECASE), path


def test_no_order_write_paths_anywhere_in_adapter_sources():
    for mod in (upstox, angelone):
        src = inspect.getsource(mod)
        for bad in ("/order/place", "/order/modify", "/order/cancel", "placeOrder",
                    "modifyOrder", "cancelOrder", "/v2/order/place", "/v3/order"):
            assert bad not in src, f"{mod.__name__} mentions {bad}"


async def test_readonly_http_blocks_unlisted_calls():
    hits = []
    transport = httpx.MockTransport(lambda r: hits.append(r) or httpx.Response(200, json={}))
    http = ReadOnlyHttp("https://api.upstox.com", upstox.READ_ALLOWLIST, transport=transport)
    for method, path in [("POST", "/v2/order/place"), ("PUT", "/v2/order/modify"),
                         ("DELETE", "/v2/order/cancel"), ("POST", "/v2/option/chain")]:
        with pytest.raises(ReadOnlyViolation):
            await http.request(method, path)
    assert hits == []  # nothing left the process
    await http.request("GET", "/v2/option/chain")
    assert len(hits) == 1
    await http.aclose()


# --------------------------------------------------------------------------- secrets


def test_redaction():
    line = ("POST token code=abc123&client_secret=s3cr3t Authorization: Bearer eyJhbGciOi.eyJzdWIi"
            "OiIx.sig api_key: K9 'totp': '123456' pin=0000")
    out = redact(line)
    for s in ("abc123", "s3cr3t", "eyJhbGciOi", "K9", "123456", "0000"):
        assert s not in out
    assert "[REDACTED" in out


def test_redacting_filter_scrubs_args():
    rec = logging.LogRecord("x", logging.INFO, __file__, 1, "token=%s", ("tok-123",), None)
    RedactingFilter().filter(rec)
    assert "tok-123" not in rec.getMessage()


# --------------------------------------------------------------------------- sessions


def test_session_expiry_is_2359_ist():
    assert session_expiry(datetime(2026, 12, 2, 9, 15, tzinfo=IST)) == \
        datetime(2026, 12, 2, 23, 59, tzinfo=IST)
    assert session_expiry(datetime(2026, 12, 2, 23, 59, 30, tzinfo=IST)) == \
        datetime(2026, 12, 3, 23, 59, tzinfo=IST)
    # A UTC timestamp is converted: 20:00 UTC is 01:30 IST the next day.
    from datetime import UTC
    assert session_expiry(datetime(2026, 12, 2, 20, 0, tzinfo=UTC)) == \
        datetime(2026, 12, 3, 23, 59, tzinfo=IST)


class FakeAdapter(BrokerReadAdapter):
    broker = BrokerId.UPSTOX

    def __init__(self, market=None):
        super().__init__()
        self.market = market
        self.closed = False

    async def connect(self, credentials):
        now = cal.now_ist()
        self.status = SessionStatus(broker=self.broker, state=SessionState.CONNECTED,
                                    feed=FeedKind.LIVE, connected_at=now,
                                    expires_at=session_expiry(now), latency_ms=42.0)
        return self.status

    async def get_option_chain(self, symbol, expiry=None, strikes=None):
        return self.market.option_chain(symbol, expiry, strikes).model_copy(
            update={"symbol": symbol.upper()})

    async def subscribe_ticks(self, instrument_keys, on_tick):
        return TickSubscription(None, instrument_keys)

    async def get_open_positions(self):
        return []

    async def get_tradebook(self):
        return []

    async def disconnect(self):
        self.closed = True


async def test_store_expires_and_closes_sessions():
    store = SessionStore()
    ad = FakeAdapter()
    exp = datetime(2026, 12, 2, 23, 59, tzinfo=IST)
    await store.put(BrokerSession("u1", ad, exp))
    assert await store.get("u1", now=exp - timedelta(minutes=1)) is not None
    assert await store.get("u1", now=exp) is None
    assert ad.closed and len(store) == 0

    ad2, ad3 = FakeAdapter(), FakeAdapter()
    await store.put(BrokerSession("u2", ad2, exp))
    await store.put(BrokerSession("u2", ad3, exp))  # reconnect replaces and closes the old one
    assert ad2.closed and not ad3.closed
    assert await store.sweep(now=exp) == 1 and ad3.closed


# --------------------------------------------------------------------------- bhavcopy

HEADER = ("TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,"
          "FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,"
          "LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,"
          "TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4")
TRADE = date(2026, 12, 1)
EXP = date(2026, 12, 8)
SPOT, VOL, R = 26150.0, 0.15, 0.10


def bhav_csv():
    t = cal.year_fraction(EXP, datetime.combine(TRADE, datetime.min.time().replace(hour=15,
                                                                                    minute=30),
                                                tzinfo=IST))
    lines = [HEADER]
    i = 1000
    for k in (26000, 26100, 26200, 26300):
        for ot in ("CE", "PE"):
            px = round(float(bsm.price(SPOT, k, t, R, VOL, ot == "CE", 0.012)), 2)
            i += 1
            lines.append(f"{TRADE},{TRADE},FO,NSE,IDO,{i},,NIFTY,,{EXP},{EXP},{k},{ot},"
                         f"NIFTY{k}{ot},1,1,1,{px},{px},{px + 10},{SPOT},{px},{65 * 500},"
                         f"{65 * 50},{65 * 40},0,0,F1,65,,,,,")
    lines.append(f"{TRADE},{TRADE},FO,NSE,IDF,999,,NIFTY,,{date(2026, 12, 29)},,,,"
                 f"NIFTYFUT,1,1,1,26300,26300,26200,{SPOT},26300,1000,10,10,0,0,F1,65,,,,,")
    lines.append(f"{TRADE},{TRADE},CM,NSE,STK,1,,RELIANCE,,,,,,X,1,1,1,1,1,1,,1,0,0,0,0,0,F1,1,,,,,")
    return "\n".join(lines) + "\n"


def test_parse_udiff():
    rows = parse_udiff("﻿" + bhav_csv())
    assert len(rows) == 9  # 8 options + 1 future; cash row dropped
    o = rows[0]
    assert (o.symbol, o.expiry, o.strike, o.option_type, o.lot_size) == ("NIFTY", EXP, 26000.0,
                                                                         "CE", 65)
    assert o.oi == 65 * 500 and o.oi_change == 65 * 50 and o.underlying == SPOT
    fut = rows[-1]
    assert fut.instrument == "IDF" and fut.strike is None and fut.option_type is None


async def test_fallback_chain_from_bhavcopy(tmp_path, monkeypatch):
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "risk_free_rate", R)
    store = BhavcopyStore(tmp_path)
    store.save(TRADE, bhav_csv())
    ad = BhavcopyFallbackAdapter(store)
    st = await ad.connect()
    assert st.state == SessionState.FALLBACK and st.feed == FeedKind.EOD
    assert st.data_as_of.date() == TRADE

    ch = await ad.get_option_chain("NIFTY")
    assert ch.expiry == EXP and ch.spot == SPOT and ch.futures == 26300 and ch.lot_size == 65
    row = next(r for r in ch.rows if r.strike == 26100)
    assert row.ce.iv == pytest.approx(15.0, abs=0.1)  # solved back from the close price
    assert row.ce.oi == 500 and row.ce.oi_change == 50 and row.ce.volume == 40
    assert row.ce.instrument_key.startswith("NSE_FO|")

    edited = await ad.get_option_chain("NIFTY", inputs=EodInputs(iv=20, spot=26500))
    row = next(r for r in edited.rows if r.strike == 26100)
    assert edited.spot == 26500 and row.ce.iv == 20.0 and row.ce.delta > 0.6

    got = []
    sub = await ad.subscribe_ticks([row.ce.instrument_key], got.append)
    await sub._task
    assert got and got[0].ltp == row.ce.ltp and got[0].broker == BrokerId.BHAVCOPY


async def test_fallback_without_data_uses_simulator(tmp_path):
    from app.config import get_settings
    from app.market.mock import MockMarketDataProvider
    ad = BhavcopyFallbackAdapter(BhavcopyStore(tmp_path / "empty"),
                                 simulator=MockMarketDataProvider(get_settings()))
    st = await ad.connect()
    assert st.feed == FeedKind.SIMULATED
    assert (await ad.get_option_chain("NIFTY", strikes=3)).rows


# --------------------------------------------------------------------------- API

SECRET = "test-secret-at-least-32-bytes-long-xx"


def auth(tier: str, sub: str = "u1") -> dict:
    now = int(time.time())
    claims = {"sub": sub, "tier": tier, "iat": now, "exp": now + 600, "aud": "niftylens-api",
              "iss": "niftylens-web"}
    if tier.startswith("PRO"):
        claims["tierExp"] = now + 86400
    return {"Authorization": f"Bearer {jwt.encode(claims, SECRET, algorithm='HS256')}"}


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("AUTH_SECRET", SECRET)
    monkeypatch.setenv("BHAVCOPY_DIR", str(tmp_path / "bhav"))
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "bhavcopy_dir", str(tmp_path / "bhav"))
    from app.main import app

    with TestClient(app) as c:
        c.app.state.adapter_factory = lambda broker: FakeAdapter(c.app.state.market)
        yield c


def test_catalog_lists_read_only_brokers(client):
    cat = {b["id"]: b for b in client.get("/api/v1/brokers").json()}
    assert cat["upstox"]["available"] and cat["angelone"]["available"]
    assert not cat["breeze"]["available"]
    assert {f["name"] for f in cat["angelone"]["fields"]} == {"api_key", "client_code", "pin",
                                                               "totp"}


def test_no_order_routes_registered(client):
    paths = [getattr(r, "path", "") for r in client.app.routes]
    assert not [p for p in paths if ORDER_WORDS.search(p) or "/order" in p]


def test_anonymous_session_is_fallback(client):
    st = client.get("/api/v1/brokers/session").json()
    assert st["state"] == "FALLBACK" and st["feed"] == "SIMULATED" and st["read_only"] is True


def test_connect_requires_login(client):
    r = client.post("/api/v1/brokers/connect", json={"broker": "angelone"})
    assert r.status_code == 401


def test_validation_errors_never_echo_secrets(client):
    body = {"broker": "angelone", "api_key": "angel-api-key-999", "client_code": "A1",
            "pin": "1234", "totp": "12x456", "extra_secret": "zzz-leak"}
    r = client.post("/api/v1/brokers/connect", json=body, headers=auth("FREE"))
    assert r.status_code == 422
    for s in ("angel-api-key-999", "1234", "12x456", "zzz-leak"):
        assert s not in r.text
    assert "totp" in r.text


def test_connect_chain_and_disconnect(client):
    body = {"broker": "upstox", "api_key": "k1234", "api_secret": "sup3r-secret-value",
            "redirect_uri": "http://localhost:3000/brokers/upstox/callback",
            "auth_code": "auth-code-xyz"}
    r = client.post("/api/v1/brokers/connect", json=body, headers=auth("FREE"))
    assert r.status_code == 200, r.text
    assert "sup3r-secret-value" not in r.text and "auth-code-xyz" not in r.text
    st = client.get("/api/v1/brokers/session", headers=auth("FREE")).json()
    assert st["state"] == "CONNECTED" and st["latency_ms"] == 42.0
    assert st["expires_at"].endswith("23:59:00+05:30")
    # Another user is unaffected.
    assert client.get("/api/v1/brokers/session", headers=auth("FREE", "u2")).json()["state"] == \
        "FALLBACK"

    free = client.get("/api/v1/brokers/chain/NIFTY", headers=auth("FREE")).json()
    assert len(free["rows"]) <= 11 and free["access"]["greeks_hidden"]
    assert free["rows"][0]["ce"]["delta"] is None
    pro = client.get("/api/v1/brokers/chain/NIFTY?strikes=8", headers=auth("PRO_MONTHLY")).json()
    assert pro["rows"][0]["ce"]["delta"] is not None

    assert client.get("/api/v1/brokers/positions", headers=auth("FREE")).json() == []
    r = client.delete("/api/v1/brokers/session", headers=auth("FREE"))
    assert r.json()["state"] == "FALLBACK"
    assert client.get("/api/v1/brokers/session", headers=auth("FREE")).json()["state"] == \
        "FALLBACK"


def test_fallback_chain_endpoint_takes_bsm_inputs(client, tmp_path):
    BhavcopyStore(tmp_path / "bhav").save(TRADE, bhav_csv())
    r = client.get("/api/v1/brokers/chain/NIFTY?iv=18&spot=26200", headers=auth("PRO_ANNUAL"))
    assert r.status_code == 200, r.text
    ch = r.json()
    assert ch["spot"] == 26200 and all(row["ce"]["iv"] == 18.0 for row in ch["rows"])


def test_tick_socket_requires_keys(client):
    from starlette.websockets import WebSocketDisconnect

    with client.websocket_connect("/api/v1/ws/brokers/ticks") as ws, \
            pytest.raises(WebSocketDisconnect) as exc:
        ws.receive_json()
    assert exc.value.code == 4400


# --------------------------------------------------------------------------- heatmap API


def _legs(client):
    r = client.post("/api/v1/strategy/template",
                    json={"symbol": "NIFTY", "template": "short_straddle"})
    assert r.status_code == 200, r.text
    return r.json()["legs"]


def test_heatmap_is_pro_only(client):
    r = client.post("/api/v1/strategy/heatmap", json={"symbol": "NIFTY", "legs": _legs(client)},
                    headers=auth("FREE"))
    assert r.status_code == 403 and r.json()["detail"]["feature"] == "whatIfSliders"


def test_heatmap_and_trade_repair(client):
    legs = _legs(client)
    r = client.post("/api/v1/strategy/heatmap",
                    json={"symbol": "NIFTY", "legs": legs, "spot_steps": 11, "iv_shift": -2},
                    headers=auth("PRO_MONTHLY"))
    assert r.status_code == 200, r.text
    hm = r.json()
    assert len(hm["spot_pcts"]) == 11 and hm["spot_pcts"][5] == 0
    assert len(hm["grid"]["pnl"]) == 11 and len(hm["grid"]["pnl"][0]) == len(hm["days_to_expiry"])
    assert hm["days_to_expiry"][-1] == 0 and len(hm["dates"]) == len(hm["days_to_expiry"])
    assert hm["grid"]["max"] >= hm["grid"]["pnl"][5][0]
    assert hm["adjusted"] is None

    ce = next(x for x in legs if x["option_type"] == "CE")
    hedge = {**ce, "side": "BUY", "strike": ce["strike"] + 300, "entry_price": None, "iv": None}
    r = client.post("/api/v1/strategy/heatmap",
                    json={"symbol": "NIFTY", "legs": legs, "adjustment_legs": [hedge],
                          "spot_range_pct": 8, "spot_steps": 9},
                    headers=auth("PRO_MONTHLY"))
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["improvement"]["pnl"][-1][-1] > 0  # long call hedge helps on a big rally
    bad = client.post("/api/v1/strategy/heatmap",
                      json={"symbol": "NIFTY", "legs": legs, "spot_steps": 10},
                      headers=auth("PRO_MONTHLY"))
    assert bad.status_code == 422
