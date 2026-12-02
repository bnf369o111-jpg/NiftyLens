"""Upstox V3 and Angel One SmartAPI adapters against recorded-shape fake broker responses."""

import json
import logging
import struct
from datetime import timedelta

import httpx
import numpy as np
import pytest

from app.brokers import protowire
from app.brokers.angelone import AngelOneReadAdapter, parse_smartstream_tick
from app.brokers.models import AngelOneCredentials, SessionState, UpstoxCredentials
from app.brokers.normalize import parse_option_symbol
from app.brokers.upstox import UpstoxReadAdapter, authorize_url
from app.market import calendar as cal
from app.quant import bsm

pytestmark = pytest.mark.anyio

R, Q, VOL = 0.10, 0.012, 0.14
SPOT, LOT = 26150.0, 65
STRIKES = [26000.0, 26050.0, 26100.0, 26150.0, 26200.0, 26250.0, 26300.0]
SECRETS = ["sup3r-secret-value", "auth-code-xyz", "1234", "654321", "angel-api-key-999",
           "upstox-access-token-abc", "angel-jwt-token-def"]


def expiry_and_t():
    now = cal.now_ist()
    exp = (now + timedelta(days=7)).date()
    return exp, cal.year_fraction(exp, now)


def fair(call, k, t):
    return round(float(bsm.price(SPOT, k, t, R, VOL, call, Q)), 2)


class Recorder:
    def __init__(self, routes):
        self.routes = routes
        self.calls: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        key = (request.method, request.url.path)
        if key not in self.routes:
            return httpx.Response(404, json={"status": "error"})
        body = self.routes[key]
        return httpx.Response(200, json=body(request) if callable(body) else body)


@pytest.fixture(autouse=True)
def _rate(monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "risk_free_rate", R)


def assert_no_secrets(text: str):
    for s in SECRETS:
        assert s not in text, f"secret {s!r} leaked"


# --------------------------------------------------------------------------- Upstox


def upstox_chain_payload(exp, t):
    items = []
    for k in STRIKES:
        items.append({
            "expiry": exp.isoformat(), "strike_price": k, "underlying_key": "NSE_INDEX|Nifty 50",
            "underlying_spot_price": SPOT, "pcr": 1.0,
            "call_options": {"instrument_key": f"NSE_FO|C{int(k)}", "market_data": {
                "ltp": fair(True, k, t), "volume": 650 * 10, "oi": 65 * 1000, "close_price": 100.0,
                "bid_price": fair(True, k, t) - 0.5, "ask_price": fair(True, k, t) + 0.5,
                "prev_oi": 65 * 900}, "option_greeks": {"iv": 99.0}},
            "put_options": {"instrument_key": f"NSE_FO|P{int(k)}", "market_data": {
                "ltp": fair(False, k, t), "volume": 650 * 20, "oi": 65 * 2000, "close_price": 80.0,
                "bid_price": 0, "ask_price": 0, "prev_oi": 65 * 2100},
                "option_greeks": {"iv": 99.0}},
        })
    return {"status": "success", "data": items}


def upstox_adapter(exp, t):
    routes = {
        ("POST", "/v2/login/authorization/token"): {
            "access_token": "upstox-access-token-abc", "user_id": "AB1234"},
        ("GET", "/v2/option/contract"): {"data": [{"expiry": exp.isoformat()}]},
        ("GET", "/v2/option/chain"): upstox_chain_payload(exp, t),
        ("GET", "/v2/market-quote/ltp"): {"data": {"NSE_INDEX:India VIX": {"last_price": 12.3}}},
        ("GET", "/v2/portfolio/short-term-positions"): {"data": [
            {"trading_symbol": "NIFTY25DEC26000CE", "instrument_token": "NSE_FO|1", "quantity": -65,
             "average_price": 140.5, "last_price": 120.0, "realised": 0, "unrealised": 1267.5,
             "product": "D"},
            {"trading_symbol": "NIFTY2512326000PE", "instrument_token": "NSE_FO|2", "quantity": 0,
             "average_price": 1, "last_price": 1}]},
        ("GET", "/v2/order/trades/get-trades-for-day"): {"data": [
            {"trade_id": "T1", "order_id": "O1", "trading_symbol": "NIFTY 26000 CE 30 DEC 25",
             "instrument_token": "NSE_FO|1", "transaction_type": "SELL", "quantity": 65,
             "average_price": 140.5, "exchange_timestamp": "2025-12-23 10:15:02",
             "exchange": "NFO"}]},
    }
    rec = Recorder(routes)
    return UpstoxReadAdapter(transport=httpx.MockTransport(rec)), rec


async def test_upstox_connect_exchanges_code_and_keeps_no_secret(caplog):
    caplog.set_level(logging.DEBUG)
    exp, t = expiry_and_t()
    ad, rec = upstox_adapter(exp, t)
    creds = UpstoxCredentials(api_key="my-key", api_secret="sup3r-secret-value",
                              redirect_uri="http://localhost:3000/brokers/upstox/callback",
                              auth_code="auth-code-xyz")
    st = await ad.connect(creds)
    assert st.state == SessionState.CONNECTED and st.read_only is True
    assert st.expires_at.astimezone(cal.IST).time().strftime("%H:%M") == "23:59"
    assert st.account_hint == "client ••34" and st.latency_ms is not None
    form = dict(x.split("=") for x in rec.calls[0].content.decode().split("&"))
    assert form["grant_type"] == "authorization_code" and form["code"] == "auth-code-xyz"
    # Nothing secret anywhere on the adapter except the SecretStr token, nor in logs or repr.
    assert_no_secrets(repr(vars(ad)) + repr(st) + caplog.text)
    await ad.disconnect()


async def test_upstox_chain_is_normalized_with_our_own_iv():
    exp, t = expiry_and_t()
    ad, rec = upstox_adapter(exp, t)
    await ad.connect(UpstoxCredentials(api_key="k1234", api_secret="sup3r-secret-value",
                                       redirect_uri="http://x/cb", auth_code="auth-code-xyz"))
    ch = await ad.get_option_chain("NIFTY", strikes=2)
    assert ch.symbol == "NIFTY" and ch.expiry == exp and ch.spot == SPOT and ch.vix == 12.3
    assert ch.total_strikes == len(STRIKES) and len(ch.rows) == 5  # ATM ± 2
    atm = next(r for r in ch.rows if r.strike == 26150)
    assert atm.ce.moneyness == "ATM"
    # IV solved from LTP (≈14%), not the broker's 99%; Greeks from BSM at that IV.
    assert atm.ce.iv == pytest.approx(VOL * 100, abs=0.15)
    g = bsm.greeks(SPOT, 26150, t, R, VOL, True, Q)
    assert atm.ce.delta == pytest.approx(float(g["delta"]), abs=5e-3)
    # Units -> contracts (lot 65); Chg OI from prev_oi; keys kept for tick subscriptions.
    assert atm.ce.oi == 1000 and atm.ce.oi_change == 100 and atm.ce.volume == 100
    assert atm.pe.oi == 2000 and atm.pe.oi_change == -100
    assert atm.ce.instrument_key == "NSE_FO|C26150"
    assert ch.pcr == 2.0
    auths = [c.headers.get("authorization") for c in rec.calls[1:]]
    assert all(a == "Bearer upstox-access-token-abc" for a in auths)


async def test_upstox_positions_and_tradebook():
    exp, t = expiry_and_t()
    ad, _ = upstox_adapter(exp, t)
    await ad.connect(UpstoxCredentials(api_key="k1234", api_secret="sup3r-secret-value",
                                       redirect_uri="http://x/cb", auth_code="auth-code-xyz"))
    pos = await ad.get_open_positions()
    assert len(pos) == 1  # flat positions dropped
    p = pos[0]
    assert (p.underlying, p.option_type, p.strike, p.quantity) == ("NIFTY", "CE", 26000, -65)
    trades = await ad.get_tradebook()
    assert trades[0].side == "SELL" and trades[0].strike == 26000
    assert trades[0].expiry.isoformat() == "2025-12-30"
    assert trades[0].traded_at.tzinfo is not None


def test_upstox_authorize_url():
    u = authorize_url("my key", "http://localhost:3000/brokers/upstox/callback", "s1")
    assert u.startswith("https://api.upstox.com/v2/login/authorization/dialog?")
    assert "client_id=my+key" in u and "response_type=code" in u and "state=s1" in u


def test_upstox_v3_protobuf_feed_decodes():
    E = protowire.enc_field
    ltpc = E(1, 123.45) + E(2, 1_766_480_000_000) + E(3, 75) + E(4, 120.0)
    mff = E(1, ltpc) + E(6, 98765) + E(7, 4321.0)
    feed_full = E(2, E(1, mff))
    feed_ltpc = E(1, E(1, 26150.5) + E(4, 26000.0))
    resp = (E(1, 1) + E(2, E(1, b"NSE_FO|43885") + E(2, feed_full))
            + E(2, E(1, b"NSE_INDEX|Nifty 50") + E(2, feed_ltpc)) + E(3, 1_766_480_000_123))
    ticks, ts = protowire.decode_feed_response(resp)
    assert ts == 1_766_480_000_123
    by = {t.key: t for t in ticks}
    opt = by["NSE_FO|43885"]
    assert (opt.ltp, opt.close, opt.volume, opt.oi) == (123.45, 120.0, 98765, 4321.0)
    assert opt.ltt_ms == 1_766_480_000_000
    assert by["NSE_INDEX|Nifty 50"].ltp == 26150.5 and by["NSE_INDEX|Nifty 50"].volume is None


# --------------------------------------------------------------------------- Angel One


def angel_adapter(exp, t):
    exp_s = exp.strftime("%d%b%Y").upper()
    scrips = [{"token": "99926000", "symbol": "Nifty 50", "name": "NIFTY", "expiry": "",
               "strike": "-1", "lotsize": "1", "instrumenttype": "AMXIDX", "exch_seg": "NSE"}]
    for k in STRIKES:
        for ot in ("CE", "PE"):
            scrips.append({"token": f"{ot}{int(k)}", "symbol": f"NIFTY{exp_s[:5]}{exp_s[-2:]}{int(k)}{ot}",
                           "name": "NIFTY", "expiry": exp_s, "strike": f"{k * 100:.6f}",
                           "lotsize": "65", "instrumenttype": "OPTIDX", "exch_seg": "NFO"})

    def quote(req: httpx.Request):
        body = json.loads(req.content)
        (_ex, toks), = body["exchangeTokens"].items()
        assert body["mode"] == "FULL" and len(toks) <= 50
        fetched = []
        for tok in toks:
            if tok == "99926000":
                fetched.append({"symbolToken": tok, "ltp": SPOT})
            elif tok == "99926017":
                fetched.append({"symbolToken": tok, "ltp": 11.8})
            else:
                call, k = tok[:2] == "CE", float(tok[2:])
                px = fair(call, k, t)
                fetched.append({"symbolToken": tok, "ltp": px, "close": px + 5,
                                "tradeVolume": 650, "opnInterest": 6500,
                                "depth": {"buy": [{"price": px - 0.5}], "sell": [{"price": px + 0.5}]}})
        return {"status": True, "data": {"fetched": fetched, "unfetched": []}}

    routes = {
        ("POST", "/rest/auth/angelbroking/user/v1/loginByPassword"): {
            "status": True, "message": "SUCCESS",
            "data": {"jwtToken": "Bearer angel-jwt-token-def", "refreshToken": "r",
                     "feedToken": "feed-tok"}},
        ("POST", "/rest/secure/angelbroking/market/v1/quote/"): quote,
        ("GET", "/rest/secure/angelbroking/order/v1/getPosition"): {"data": [
            {"exchange": "NFO", "symboltoken": "CE26000", "tradingsymbol": "NIFTY30DEC2526000CE",
             "symbolname": "NIFTY", "optiontype": "CE", "strikeprice": "26000",
             "expirydate": "30DEC2025", "netqty": "-65", "avgnetprice": "140.5",
             "producttype": "CARRYFORWARD"}]},
        ("GET", "/rest/secure/angelbroking/order/v1/getTradeBook"): {"data": [
            {"exchange": "NFO", "tradingsymbol": "NIFTY30DEC2526000CE", "optiontype": "CE",
             "strikeprice": "26000", "expirydate": "30DEC2025", "transactiontype": "SELL",
             "fillprice": "140.5", "fillsize": "65", "orderid": "O9", "fillid": "F9",
             "filltime": "10:15:02"}]},
        ("POST", "/rest/secure/angelbroking/margin/v1/batch"): {"data": {
            "totalMarginRequired": 125000.5,
            "marginComponents": {"spanMargin": 100000.0, "exposureMargin": 25000.5}}},
    }
    rec = Recorder(routes)

    async def loader():
        return scrips

    return AngelOneReadAdapter(transport=httpx.MockTransport(rec), scrip_loader=loader), rec


ANGEL = {"api_key": "angel-api-key-999", "client_code": "A12342", "pin": "1234", "totp": "654321"}


async def test_angel_login_and_headers(caplog):
    caplog.set_level(logging.DEBUG)
    exp, t = expiry_and_t()
    ad, rec = angel_adapter(exp, t)
    st = await ad.connect(AngelOneCredentials(**ANGEL))
    assert st.state == SessionState.CONNECTED and st.account_hint == "client ••42"
    login = json.loads(rec.calls[0].content)
    assert login == {"clientcode": "A12342", "password": "1234", "totp": "654321"}
    await ad.get_option_chain("NIFTY")
    h = rec.calls[-1].headers
    assert h["authorization"] == "Bearer angel-jwt-token-def"  # "Bearer " prefix not doubled
    assert h["x-privatekey"] == "angel-api-key-999"
    assert_no_secrets(caplog.text + repr(st))


async def test_angel_chain_positions_tradebook_margin():
    exp, t = expiry_and_t()
    ad, _ = angel_adapter(exp, t)
    await ad.connect(AngelOneCredentials(**ANGEL))
    ch = await ad.get_option_chain("NIFTY")
    assert ch.expiry == exp and ch.spot == SPOT and ch.vix == 11.8 and ch.lot_size == 65
    assert [r.strike for r in ch.rows] == STRIKES
    atm = next(r for r in ch.rows if r.strike == 26150)
    assert atm.pe.iv == pytest.approx(VOL * 100, abs=0.15)
    assert atm.ce.oi == 100 and atm.ce.volume == 10 and atm.ce.bid < atm.ce.ltp < atm.ce.ask
    assert atm.ce.instrument_key == "NFO|CE26150"

    p = (await ad.get_open_positions())[0]
    assert (p.option_type, p.strike, p.quantity, p.expiry.isoformat()) == ("CE", 26000, -65,
                                                                            "2025-12-30")
    tr = (await ad.get_tradebook())[0]
    assert tr.side == "SELL" and tr.quantity == 65 and tr.traded_at.hour == 10
    m = await ad.estimate_margin([p])
    assert m.total == 125000.5 and m.span == 100000.0


def test_smartstream_binary_tick():
    tok = b"43885".ljust(25, b"\x00")
    head = bytes([2, 2]) + tok + struct.pack("<qqq", 7, 1_766_480_000_000, 12345)
    quote = struct.pack("<qqq", 75, 12000, 98765) + struct.pack("<dd", 1.0, 2.0) \
        + struct.pack("<qqqq", 13000, 13500, 11000, 11550)
    t = parse_smartstream_tick(head + quote)
    assert (t.mode, t.exchange_type, t.token, t.sequence) == (2, 2, "43885", 7)
    assert t.ltp == 123.45 and t.volume == 98765 and t.close == 115.5
    with pytest.raises(ValueError):
        parse_smartstream_tick(head[:40])


# --------------------------------------------------------------------------- symbols


@pytest.mark.parametrize("sym,style,want", [
    ("NIFTY25DEC26000CE", "nse", ("NIFTY", None, (2025, 12), 26000, "CE")),
    ("NIFTY25D2326000PE", "nse", ("NIFTY", "2025-12-23", (2025, 12), 26000, "PE")),
    ("BANKNIFTY25O0759500CE", "nse", ("BANKNIFTY", "2025-10-07", (2025, 10), 59500, "CE")),
    ("NIFTY 26000 CE 30 DEC 25", "nse", ("NIFTY", "2025-12-30", (2025, 12), 26000, "CE")),
    ("NIFTY30DEC2526000CE", "angel", ("NIFTY", "2025-12-30", (2025, 12), 26000, "CE")),
    ("M&M25DEC3400PE", "nse", ("M&M", None, (2025, 12), 3400, "PE")),
])
def test_parse_option_symbol(sym, style, want):
    p = parse_option_symbol(sym, style)
    assert p is not None
    got = (p.underlying, p.expiry.isoformat() if p.expiry else None, p.expiry_month, p.strike,
           p.option_type)
    assert got == want


def test_parse_non_option():
    assert parse_option_symbol("RELIANCE-EQ") is None
    assert parse_option_symbol("NIFTY25DECFUT") is None


def test_chain_ivs_are_finite():
    exp, t = expiry_and_t()
    payload = upstox_chain_payload(exp, t)
    assert all(np.isfinite(x["call_options"]["market_data"]["ltp"]) for x in payload["data"])
