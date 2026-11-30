import itertools
import math

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app
from app.market.mock import MockMarketDataProvider
from app.quant import bsm


@pytest.fixture(scope="module")
def engine():
    return MockMarketDataProvider(Settings(mock_seed=7))


def test_chain_shape_and_atm(engine):
    ch = engine.option_chain("NIFTY", strikes=5)
    assert len(ch.rows) == 11
    atm = [r for r in ch.rows if r.ce.moneyness == "ATM"]
    assert len(atm) == 1 and atm[0].strike == ch.atm_strike
    assert abs(ch.atm_strike - ch.spot) <= ch.strike_step / 2
    assert ch.lot_size == 65
    strikes = [r.strike for r in ch.rows]
    assert strikes == sorted(strikes)
    assert all(math.isclose(b - a, 50) for a, b in itertools.pairwise(strikes))


def test_itm_otm_shading(engine):
    ch = engine.option_chain("BANKNIFTY")
    for r in ch.rows:
        if r.ce.moneyness == "ATM":
            continue
        assert (r.ce.moneyness == "ITM") == (r.strike < ch.spot)
        assert (r.pe.moneyness == "ITM") == (r.strike > ch.spot)


def test_prices_on_tick_and_monotonic(engine):
    ch = engine.option_chain("NIFTY")
    ce = [r.ce.ltp for r in ch.rows]
    pe = [r.pe.ltp for r in ch.rows]
    assert all(round(p / 0.05, 6).is_integer() for p in ce + pe)
    assert all(a >= b for a, b in itertools.pairwise(ce))  # calls fall with strike
    assert all(a <= b for a, b in itertools.pairwise(pe))  # puts rise with strike


def test_put_call_parity(engine):
    ch = engine.option_chain("NIFTY", expiry=engine.expiries("NIFTY")[-1], strikes=3)
    t = ch.days_to_expiry / 365
    q = 0.012
    for r in ch.rows:
        lhs = r.ce.ltp - r.pe.ltp
        rhs = ch.spot * math.exp(-q * t) - r.strike * math.exp(-ch.risk_free_rate * t)
        assert abs(lhs - rhs) < 0.15  # two 0.05 roundings + spot rounding


def test_iv_has_put_skew(engine):
    ch = engine.option_chain("NIFTY", strikes=10)
    assert ch.rows[0].pe.iv > ch.rows[len(ch.rows) // 2].pe.iv


def test_greeks_signs(engine):
    for r in engine.option_chain("SENSEX", strikes=5).rows:
        assert 0 <= r.ce.delta <= 1 and -1 <= r.pe.delta <= 0
        assert r.ce.gamma > 0 and r.ce.vega > 0 and r.ce.theta < 0


def test_ticks_move_spot_and_oi(engine):
    before = engine.option_chain("NIFTY")
    for _ in range(50):
        engine.step()
    after = engine.option_chain("NIFTY")
    assert after.spot != before.spot
    assert [r.ce.oi for r in after.rows] != [r.ce.oi for r in before.rows]
    assert all(a.ce.volume >= b.ce.volume for a, b in zip(after.rows, before.rows, strict=True))


def test_max_pain_and_pcr(engine):
    ch = engine.option_chain("NIFTY")
    assert 0.3 < ch.pcr < 3
    assert any(r.strike == ch.max_pain for r in ch.rows)


def test_bsm_reference_value():
    # Hull, Options Futures & Other Derivatives: S=42 K=40 r=10% sigma=20% T=0.5
    assert round(float(bsm.price(42, 40, 0.5, 0.1, 0.2, True)), 2) == 4.76
    assert round(float(bsm.price(42, 40, 0.5, 0.1, 0.2, False)), 2) == 0.81


def test_api_endpoints():
    with TestClient(app) as client:
        assert client.get("/health").json()["provider"] == "mock"
        assert len(client.get("/api/v1/instruments").json()) >= 20
        r = client.get("/api/v1/chain/FINNIFTY", params={"strikes": 5})
        assert r.status_code == 200 and len(r.json()["rows"]) == 11
        assert client.get("/api/v1/chain/NOPE").status_code == 404
        assert client.get("/api/v1/chain/NIFTY", params={"expiry": "2020-01-01"}).status_code == 404
        with client.websocket_connect("/api/v1/ws/chain/NIFTY?strikes=2") as ws:
            assert len(ws.receive_json()["rows"]) == 5
