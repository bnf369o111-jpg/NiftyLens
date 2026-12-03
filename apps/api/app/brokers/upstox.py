"""Upstox read-only adapter: OAuth token exchange, REST option chain, portfolio reads and the
Market Data Feed V3 WebSocket.

Flow
  1. The browser opens the Upstox login dialog (AUTHORIZE_URL) with the user's API key.
  2. Upstox redirects back to the app with `?code=`; the browser posts code + key + secret
     (decrypted from its local vault) to /api/v1/brokers/connect.
  3. `connect()` exchanges the code for the day's access token. The secret is not kept.

Endpoints used (all reads; the token exchange is the only POST):
  POST /v2/login/authorization/token
  GET  /v2/option/chain                      chain with OI, volume, bid/ask per strike
  GET  /v2/option/contract                   listed expiries
  GET  /v2/market-quote/ltp                  India VIX
  GET  /v2/portfolio/short-term-positions
  GET  /v2/order/trades/get-trades-for-day   (read: today's executed trades)
  GET  /v3/feed/market-data-feed/authorize   one-time wss:// URL for the protobuf tick feed
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import date, datetime
from urllib.parse import urlencode

import httpx
from pydantic import SecretStr

from app.brokers.base import (
    BrokerAuthError,
    BrokerError,
    BrokerReadAdapter,
    ReadOnlyHttp,
    TickCallback,
    TickSubscription,
    emit,
)
from app.brokers.feed import run_feed
from app.brokers.models import (
    BrokerId,
    FeedKind,
    Position,
    SessionState,
    SessionStatus,
    Tick,
    Trade,
    UpstoxCredentials,
)
from app.brokers.normalize import RawQuote, RawStrike, build_chain, parse_option_symbol
from app.brokers.protowire import decode_feed_response
from app.brokers.sessions import session_expiry
from app.config import get_settings
from app.market import calendar as cal
from app.market.models import OptionChain

BASE_URL = "https://api.upstox.com"
AUTHORIZE_URL = "https://api.upstox.com/v2/login/authorization/dialog"

READ_ALLOWLIST = (
    ("POST", "/v2/login/authorization/token"),
    ("GET", "/v2/option/chain"),
    ("GET", "/v2/option/contract"),
    ("GET", "/v2/market-quote/ltp"),
    ("GET", "/v2/portfolio/short-term-positions"),
    ("GET", "/v2/order/trades/get-trades-for-day"),
    ("GET", "/v3/feed/market-data-feed/authorize"),
    ("DELETE", "/v2/logout"),  # ends the session token; not an order endpoint
)

# Underlying instrument keys. F&O stocks need the instrument master (NSE_EQ|<ISIN>); pass a raw
# key such as "NSE_EQ|INE002A01018" for those until the master loader lands.
INDEX_KEYS = {
    "NIFTY": "NSE_INDEX|Nifty 50",
    "BANKNIFTY": "NSE_INDEX|Nifty Bank",
    "FINNIFTY": "NSE_INDEX|Nifty Fin Service",
    "MIDCPNIFTY": "NSE_INDEX|NIFTY MID SELECT",
    "SENSEX": "BSE_INDEX|SENSEX",
}
VIX_KEY = "NSE_INDEX|India VIX"


def authorize_url(api_key: str, redirect_uri: str, state: str | None = None) -> str:
    q = {"response_type": "code", "client_id": api_key, "redirect_uri": redirect_uri}
    if state:
        q["state"] = state
    return f"{AUTHORIZE_URL}?{urlencode(q)}"


def underlying_key(symbol: str) -> str:
    if "|" in symbol:
        return symbol
    key = INDEX_KEYS.get(symbol.upper())
    if key is None:
        raise BrokerError(f"{symbol} needs an Upstox instrument key (e.g. NSE_EQ|<ISIN>)")
    return key


class UpstoxReadAdapter(BrokerReadAdapter):
    broker = BrokerId.UPSTOX

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None,
                 feed_mode: str = "ltpc") -> None:
        super().__init__()
        self.http = ReadOnlyHttp(BASE_URL, READ_ALLOWLIST, transport=transport,
                                 headers={"Accept": "application/json"})
        self._token: SecretStr | None = None
        self._expiries: dict[str, tuple[date, list[date]]] = {}
        self.feed_mode = feed_mode  # ltpc | full | option_greeks | full_d30

    # ------------------------------------------------------------------ session

    def _auth(self) -> dict[str, str]:
        if self._token is None:
            raise BrokerAuthError("not connected to Upstox")
        return {"Authorization": f"Bearer {self._token.get_secret_value()}"}

    async def connect(self, credentials: UpstoxCredentials) -> SessionStatus:
        data = await self.http.post_json(
            "/v2/login/authorization/token",
            data={
                "code": credentials.auth_code.get_secret_value(),
                "client_id": credentials.api_key,
                "client_secret": credentials.api_secret.get_secret_value(),
                "redirect_uri": credentials.redirect_uri,
                "grant_type": "authorization_code",
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        token = data.get("access_token")
        if not token:
            raise BrokerAuthError("Upstox did not return an access token; log in again")
        self._token = SecretStr(token)
        now = cal.now_ist()
        uid = str(data.get("user_id") or "")
        self.status = SessionStatus(
            broker=self.broker, state=SessionState.CONNECTED, feed=FeedKind.LIVE,
            connected_at=now, expires_at=session_expiry(now),
            latency_ms=self.http.last_latency_ms,
            account_hint=f"client ••{uid[-2:]}" if uid else None,
        )
        return self.status

    async def disconnect(self) -> None:
        if self._token is not None:
            try:
                await self.http.request("DELETE", "/v2/logout", headers=self._auth())
            except BrokerError:
                pass
        self._token = None
        await self.http.aclose()

    # ------------------------------------------------------------------ chain

    async def _list_expiries(self, key: str) -> list[date]:
        today = cal.now_ist().date()
        cached = self._expiries.get(key)
        if cached and cached[0] == today:
            return cached[1]
        data = await self.http.get_json("/v2/option/contract", params={"instrument_key": key},
                                        headers=self._auth())
        exps = sorted({date.fromisoformat(c["expiry"][:10]) for c in data.get("data") or []
                       if c.get("expiry")})
        exps = [e for e in exps if e >= today]
        self._expiries[key] = (today, exps)
        return exps

    async def _vix(self) -> float | None:
        try:
            data = await self.http.get_json("/v2/market-quote/ltp",
                                            params={"instrument_key": VIX_KEY},
                                            headers=self._auth())
        except BrokerError:
            return None
        for v in (data.get("data") or {}).values():
            return float(v.get("last_price") or 0.0) or None
        return None

    async def get_option_chain(self, symbol: str, expiry: date | None = None,
                               strikes: int | None = None) -> OptionChain:
        key = underlying_key(symbol)
        expiries = await self._list_expiries(key)
        if expiry is None:
            if not expiries:
                raise BrokerError(f"Upstox lists no expiries for {symbol}")
            expiry = expiries[0]
        data, vix = await asyncio.gather(
            self.http.get_json("/v2/option/chain",
                               params={"instrument_key": key, "expiry_date": expiry.isoformat()},
                               headers=self._auth()),
            self._vix(),
        )
        items = data.get("data") or []
        if not items:
            raise BrokerError(f"Upstox returned an empty chain for {symbol} {expiry}")
        spot = float(items[0].get("underlying_spot_price") or 0.0)
        rows = [RawStrike(strike=float(it["strike_price"]),
                          ce=_raw(it.get("call_options") or {}),
                          pe=_raw(it.get("put_options") or {})) for it in items]
        chain = build_chain(symbol=symbol if "|" not in symbol else key.split("|")[1],
                            expiry=expiry, spot=spot, rows=rows, now=cal.now_ist(),
                            r=get_settings().risk_free_rate, expiries=expiries or [expiry],
                            vix=vix, strikes=strikes)
        self.feed_latency_ms = self.feed_latency_ms or self.http.last_latency_ms
        return chain

    # ------------------------------------------------------------------ portfolio (read)

    async def get_open_positions(self) -> list[Position]:
        data = await self.http.get_json("/v2/portfolio/short-term-positions",
                                        headers=self._auth())
        out = []
        for p in data.get("data") or []:
            qty = int(p.get("quantity") or 0)
            if qty == 0:
                continue
            sym = p.get("trading_symbol") or p.get("tradingsymbol") or ""
            opt = parse_option_symbol(sym)
            out.append(Position(
                broker=self.broker, instrument_key=p.get("instrument_token"), trading_symbol=sym,
                underlying=opt.underlying if opt else None,
                option_type=opt.option_type if opt else None,
                strike=opt.strike if opt else None, expiry=opt.expiry if opt else None,
                product=p.get("product"), quantity=qty,
                avg_price=float(p.get("average_price") or 0.0),
                ltp=_f(p.get("last_price")), realised_pnl=float(p.get("realised") or 0.0),
                unrealised_pnl=float(p.get("unrealised") or 0.0)))
        return out

    async def get_tradebook(self) -> list[Trade]:
        data = await self.http.get_json("/v2/order/trades/get-trades-for-day",
                                        headers=self._auth())
        out = []
        for t in data.get("data") or []:
            sym = t.get("trading_symbol") or t.get("tradingsymbol") or ""
            opt = parse_option_symbol(sym)
            out.append(Trade(
                broker=self.broker, trade_id=str(t.get("trade_id")),
                order_id=_s(t.get("order_id")), instrument_key=t.get("instrument_token"),
                trading_symbol=sym, underlying=opt.underlying if opt else None,
                option_type=opt.option_type if opt else None,
                strike=opt.strike if opt else None, expiry=opt.expiry if opt else None,
                side="BUY" if str(t.get("transaction_type")).upper() == "BUY" else "SELL",
                quantity=abs(int(t.get("quantity") or 0)),
                price=float(t.get("average_price") or 0.0),
                traded_at=_dt(t.get("exchange_timestamp") or t.get("order_timestamp")),
                exchange=t.get("exchange")))
        return out

    # ------------------------------------------------------------------ ticks

    async def _feed_url(self) -> tuple[str, dict[str, str]]:
        data = await self.http.get_json("/v3/feed/market-data-feed/authorize",
                                        headers=self._auth())
        d = data.get("data") or {}
        url = d.get("authorized_redirect_uri") or d.get("authorizedRedirectUri")
        if not url:
            raise BrokerError("Upstox did not return a feed URL")
        return url, {}

    async def subscribe_ticks(self, instrument_keys: list[str],
                              on_tick: TickCallback) -> TickSubscription:
        keys = list(dict.fromkeys(instrument_keys))
        self._auth()  # fail fast if not connected

        async def on_open(ws) -> None:
            msg = {"guid": uuid.uuid4().hex, "method": "sub",
                   "data": {"mode": self.feed_mode, "instrumentKeys": keys}}
            await ws.send(json.dumps(msg).encode())  # V3 expects the JSON as a binary frame

        async def on_message(frame) -> None:
            if not isinstance(frame, bytes):
                return  # market_info / text frames carry no prices
            now = cal.now_ist()
            ticks, _ = decode_feed_response(frame)
            for ft in ticks:
                ltt = _ms(ft.ltt_ms)
                self._record_tick_latency(ltt, now)
                await emit(on_tick, Tick(broker=self.broker, instrument_key=ft.key, ltp=ft.ltp,
                                         ltt=ltt, close=ft.close, volume=ft.volume, oi=ft.oi,
                                         received_at=now))

        task = asyncio.create_task(run_feed("upstox", self._feed_url, on_open, on_message))
        return TickSubscription(task, keys)


def _raw(side: dict) -> RawQuote:
    md = side.get("market_data") or {}
    gk = side.get("option_greeks") or {}
    prev_oi = md.get("prev_oi")
    return RawQuote(
        ltp=float(md.get("ltp") or 0.0), close=_f(md.get("close_price")),
        bid=_f(md.get("bid_price")), ask=_f(md.get("ask_price")),
        volume=int(md.get("volume") or 0), oi=int(md.get("oi") or 0),
        prev_oi=int(prev_oi) if prev_oi is not None else None,
        broker_iv=_f(gk.get("iv")), instrument_key=side.get("instrument_key"))


def _f(x) -> float | None:
    return None if x in (None, "") else float(x)


def _s(x) -> str | None:
    return None if x in (None, "") else str(x)


def _ms(ms: int | None) -> datetime | None:
    return datetime.fromtimestamp(ms / 1000, tz=cal.IST) if ms else None


def _dt(x) -> datetime | None:
    if not x:
        return None
    try:
        d = datetime.fromisoformat(str(x).replace(" ", "T"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=cal.IST)
