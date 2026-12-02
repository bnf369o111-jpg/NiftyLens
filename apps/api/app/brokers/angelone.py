"""Angel One SmartAPI read-only adapter: TOTP login, quotes-based option chain, positions,
tradebook, margin calculator, and the SmartStream WebSocket 2.0 tick feed.

SmartAPI has no single option-chain call, so the chain is assembled from the public scrip master
(token per strike) plus batched FULL-mode quotes (50 tokens per call).

Endpoints used (reads; login, quote and margin are POSTs by SmartAPI's design):
  POST /rest/auth/angelbroking/user/v1/loginByPassword
  POST /rest/secure/angelbroking/market/v1/quote/
  GET  /rest/secure/angelbroking/order/v1/getPosition     (read)
  GET  /rest/secure/angelbroking/order/v1/getTradeBook    (read)
  POST /rest/secure/angelbroking/margin/v1/batch          (calculator; places nothing)
  POST /rest/secure/angelbroking/user/v1/logout
  WSS  wss://smartapisocket.angelone.in/smart-stream

The binary tick layout and index tokens below follow SmartAPI's WebSocket 2.0 docs; re-check
them against a live session before relying on them.
"""

from __future__ import annotations

import asyncio
import json
import struct
import uuid
from dataclasses import dataclass
from datetime import date, datetime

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
    AngelOneCredentials,
    BrokerId,
    FeedKind,
    MarginEstimate,
    Position,
    SessionState,
    SessionStatus,
    Tick,
    Trade,
)
from app.brokers.normalize import RawQuote, RawStrike, build_chain, parse_option_symbol
from app.brokers.sessions import session_expiry
from app.config import get_settings
from app.market import calendar as cal
from app.market.models import OptionChain

BASE_URL = "https://apiconnect.angelone.in"
WS_URL = "wss://smartapisocket.angelone.in/smart-stream"
SCRIP_MASTER_URL = ("https://margincalculator.angelbroking.com/OpenAPI_File/files/"
                    "OpenAPIScripMaster.json")

LOGIN = "/rest/auth/angelbroking/user/v1/loginByPassword"
LOGOUT = "/rest/secure/angelbroking/user/v1/logout"
QUOTE = "/rest/secure/angelbroking/market/v1/quote/"
POSITIONS = "/rest/secure/angelbroking/order/v1/getPosition"
TRADEBOOK = "/rest/secure/angelbroking/order/v1/getTradeBook"
MARGIN = "/rest/secure/angelbroking/margin/v1/batch"

READ_ALLOWLIST = (
    ("POST", LOGIN), ("POST", LOGOUT), ("POST", QUOTE), ("GET", POSITIONS),
    ("GET", TRADEBOOK), ("POST", MARGIN),
)

# Spot index tokens (exchange, token) and the derivatives segment their options trade on.
INDEX_TOKENS = {
    "NIFTY": ("NSE", "99926000", "NFO"),
    "BANKNIFTY": ("NSE", "99926009", "NFO"),
    "FINNIFTY": ("NSE", "99926037", "NFO"),
    "MIDCPNIFTY": ("NSE", "99926074", "NFO"),
    "SENSEX": ("BSE", "99919000", "BFO"),
}
VIX_TOKEN = ("NSE", "99926017")

# SmartStream exchange types
EXCHANGE_TYPE = {"NSE": 1, "NFO": 2, "BSE": 3, "BFO": 4, "MCX": 5, "NCX": 7, "CDS": 13}
EXCHANGE_NAME = {v: k for k, v in EXCHANGE_TYPE.items()}
MODE_LTP, MODE_QUOTE, MODE_SNAP = 1, 2, 3
QUOTE_BATCH = 50


@dataclass(frozen=True)
class ScripRow:
    token: str
    symbol: str
    name: str
    expiry: date
    strike: float
    option_type: str
    lot_size: int
    exch_seg: str


def parse_scrip_master(items: list[dict]) -> list[ScripRow]:
    """Option rows of OpenAPIScripMaster.json. Strikes there are in paise (x100)."""
    out = []
    for it in items:
        if it.get("instrumenttype") not in ("OPTIDX", "OPTSTK"):
            continue
        sym = str(it.get("symbol", ""))
        ot = sym[-2:]
        if ot not in ("CE", "PE"):
            continue
        try:
            exp = datetime.strptime(str(it["expiry"]).title(), "%d%b%Y").date()
            out.append(ScripRow(token=str(it["token"]), symbol=sym, name=str(it["name"]),
                                expiry=exp, strike=float(it["strike"]) / 100.0, option_type=ot,
                                lot_size=int(float(it.get("lotsize") or 1)),
                                exch_seg=str(it.get("exch_seg"))))
        except (KeyError, ValueError):
            continue
    return out


@dataclass
class SmartTick:
    mode: int
    exchange_type: int
    token: str
    sequence: int
    exchange_ts_ms: int
    ltp: float
    volume: int | None = None
    close: float | None = None
    oi: int | None = None


def parse_smartstream_tick(buf: bytes) -> SmartTick:
    """Little-endian SmartStream 2.0 frame. Prices are in paise for NSE/BSE segments."""
    if len(buf) < 51:
        raise ValueError("short SmartStream frame")
    mode, ex = buf[0], buf[1]
    token = buf[2:27].split(b"\x00", 1)[0].decode()
    seq, ts, ltp = struct.unpack_from("<qqq", buf, 27)
    div = 10_000_000.0 if ex == EXCHANGE_TYPE["CDS"] else 100.0
    tick = SmartTick(mode, ex, token, seq, ts, ltp / div)
    if mode >= MODE_QUOTE and len(buf) >= 123:
        tick.volume = struct.unpack_from("<q", buf, 67)[0]
        tick.close = struct.unpack_from("<q", buf, 115)[0] / div
    if mode >= MODE_SNAP and len(buf) >= 139:
        tick.oi = struct.unpack_from("<q", buf, 131)[0]
    return tick


class AngelOneReadAdapter(BrokerReadAdapter):
    broker = BrokerId.ANGELONE

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None,
                 scrip_loader=None, tick_mode: int = MODE_QUOTE) -> None:
        super().__init__()
        self.http = ReadOnlyHttp(BASE_URL, READ_ALLOWLIST, transport=transport)
        self._jwt: SecretStr | None = None
        self._feed: SecretStr | None = None
        self._api_key: SecretStr | None = None  # sent as X-PrivateKey on every call
        self._client_code: str | None = None
        self._scrip: tuple[date, list[ScripRow]] | None = None
        self._scrip_loader = scrip_loader or _download_scrip_master
        self.tick_mode = tick_mode

    # ------------------------------------------------------------------ session

    def _headers(self, auth: bool = True) -> dict[str, str]:
        if self._api_key is None:
            raise BrokerAuthError("not connected to Angel One")
        h = {
            "Content-Type": "application/json", "Accept": "application/json",
            "X-UserType": "USER", "X-SourceID": "WEB",
            # SmartAPI requires these headers; the server-side values are fine for read calls.
            "X-ClientLocalIP": "127.0.0.1", "X-ClientPublicIP": "127.0.0.1",
            "X-MACAddress": "00:00:00:00:00:00",
            "X-PrivateKey": self._api_key.get_secret_value(),
        }
        if auth:
            if self._jwt is None:
                raise BrokerAuthError("not connected to Angel One")
            h["Authorization"] = f"Bearer {self._jwt.get_secret_value()}"
        return h

    async def connect(self, credentials: AngelOneCredentials) -> SessionStatus:
        # The API key has to ride along on every SmartAPI call, so it lives in memory for the
        # session (like the JWT) and dies with it at 23:59 IST. PIN and TOTP are dropped here.
        self._api_key = credentials.api_key
        self._client_code = credentials.client_code
        body = {"clientcode": credentials.client_code,
                "password": credentials.pin.get_secret_value(),
                "totp": credentials.totp.get_secret_value()}
        data = await self.http.post_json(LOGIN, json=body, headers=self._headers(auth=False))
        d = data.get("data") or {}
        if not data.get("status") or not d.get("jwtToken"):
            self._api_key = None
            raise BrokerAuthError(f"Angel One login failed: {data.get('message') or 'rejected'}")
        self._jwt = SecretStr(str(d["jwtToken"]).removeprefix("Bearer ").strip())
        self._feed = SecretStr(str(d.get("feedToken") or ""))
        now = cal.now_ist()
        self.status = SessionStatus(
            broker=self.broker, state=SessionState.CONNECTED, feed=FeedKind.LIVE,
            connected_at=now, expires_at=session_expiry(now),
            latency_ms=self.http.last_latency_ms,
            account_hint=f"client ••{credentials.client_code[-2:]}")
        return self.status

    async def disconnect(self) -> None:
        if self._jwt is not None and self._client_code:
            try:
                await self.http.request("POST", LOGOUT, json={"clientcode": self._client_code},
                                        headers=self._headers())
            except BrokerError:
                pass
        self._jwt = self._feed = self._api_key = None
        await self.http.aclose()

    # ------------------------------------------------------------------ chain

    async def _scrips(self) -> list[ScripRow]:
        today = cal.now_ist().date()
        if self._scrip is None or self._scrip[0] != today:
            self._scrip = (today, parse_scrip_master(await self._scrip_loader()))
        return self._scrip[1]

    async def _quotes(self, exchange: str, tokens: list[str]) -> dict[str, dict]:
        batches = [tokens[i:i + QUOTE_BATCH] for i in range(0, len(tokens), QUOTE_BATCH)]

        async def one(batch: list[str]) -> list[dict]:
            data = await self.http.post_json(
                QUOTE, json={"mode": "FULL", "exchangeTokens": {exchange: batch}},
                headers=self._headers())
            return (data.get("data") or {}).get("fetched") or []

        out: dict[str, dict] = {}
        for rows in await asyncio.gather(*(one(b) for b in batches)):
            for r in rows:
                out[str(r.get("symbolToken"))] = r
        return out

    async def get_option_chain(self, symbol: str, expiry: date | None = None,
                               strikes: int | None = None) -> OptionChain:
        sym = symbol.upper()
        idx = INDEX_TOKENS.get(sym)
        scrips = [s for s in await self._scrips() if s.name == sym]
        today = cal.now_ist().date()
        expiries = sorted({s.expiry for s in scrips if s.expiry >= today})
        if not expiries:
            raise BrokerError(f"Angel One lists no option contracts for {sym}")
        expiry = expiry or expiries[0]
        legs = [s for s in scrips if s.expiry == expiry]
        if not legs:
            raise BrokerError(f"No {sym} contracts expiring {expiry}")
        seg = legs[0].exch_seg

        if idx is None:
            raise BrokerError(f"{sym}: spot token lookup for stocks needs the equity scrip rows")
        spot_ex, spot_tok, _ = idx
        spot_q, vix_q, opt_q = await asyncio.gather(
            self._quotes(spot_ex, [spot_tok]),
            self._quotes(VIX_TOKEN[0], [VIX_TOKEN[1]]),
            self._quotes(seg, [s.token for s in legs]))
        spot = float((spot_q.get(spot_tok) or {}).get("ltp") or 0.0)
        if spot <= 0:
            raise BrokerError(f"no spot price for {sym}")
        vix = (vix_q.get(VIX_TOKEN[1]) or {}).get("ltp")

        by_strike: dict[float, dict[str, RawQuote]] = {}
        for s in legs:
            q = opt_q.get(s.token) or {}
            depth = q.get("depth") or {}
            bid = (depth.get("buy") or [{}])[0].get("price")
            ask = (depth.get("sell") or [{}])[0].get("price")
            by_strike.setdefault(s.strike, {})[s.option_type] = RawQuote(
                ltp=float(q.get("ltp") or 0.0), close=_f(q.get("close")),
                bid=_f(bid) or None, ask=_f(ask) or None,
                volume=int(q.get("tradeVolume") or 0), oi=int(q.get("opnInterest") or 0),
                instrument_key=f"{seg}|{s.token}")
        rows = [RawStrike(k, v.get("CE", RawQuote()), v.get("PE", RawQuote()))
                for k, v in by_strike.items()]
        self.feed_latency_ms = self.feed_latency_ms or self.http.last_latency_ms
        return build_chain(symbol=sym, expiry=expiry, spot=spot, rows=rows, now=cal.now_ist(),
                           r=get_settings().risk_free_rate, expiries=expiries,
                           vix=_f(vix), strikes=strikes, lot_size=legs[0].lot_size)

    # ------------------------------------------------------------------ portfolio (read)

    async def get_open_positions(self) -> list[Position]:
        data = await self.http.get_json(POSITIONS, headers=self._headers())
        out = []
        for p in data.get("data") or []:
            qty = int(float(p.get("netqty") or 0))
            if qty == 0:
                continue
            sym = str(p.get("tradingsymbol") or "")
            opt = parse_option_symbol(sym, style="angel")
            ot = p.get("optiontype") or (opt.option_type if opt else None)
            out.append(Position(
                broker=self.broker, instrument_key=f"{p.get('exchange')}|{p.get('symboltoken')}",
                trading_symbol=sym, underlying=p.get("symbolname") or (opt and opt.underlying),
                option_type=ot if ot in ("CE", "PE") else None,
                strike=_pos(p.get("strikeprice")) or (opt.strike if opt else None),
                expiry=_angel_date(p.get("expirydate")) or (opt.expiry if opt else None),
                product=p.get("producttype"), quantity=qty,
                avg_price=float(p.get("avgnetprice") or p.get("netprice") or 0.0),
                ltp=_f(p.get("ltp")), realised_pnl=float(p.get("realised") or 0.0),
                unrealised_pnl=float(p.get("unrealised") or p.get("pnl") or 0.0)))
        return out

    async def get_tradebook(self) -> list[Trade]:
        data = await self.http.get_json(TRADEBOOK, headers=self._headers())
        out = []
        today = cal.now_ist().date()
        for t in data.get("data") or []:
            sym = str(t.get("tradingsymbol") or "")
            opt = parse_option_symbol(sym, style="angel")
            ot = t.get("optiontype") or (opt.option_type if opt else None)
            out.append(Trade(
                broker=self.broker, trade_id=str(t.get("fillid")), order_id=_s(t.get("orderid")),
                instrument_key=None, trading_symbol=sym,
                underlying=opt.underlying if opt else None,
                option_type=ot if ot in ("CE", "PE") else None,
                strike=_pos(t.get("strikeprice")) or (opt.strike if opt else None),
                expiry=_angel_date(t.get("expirydate")) or (opt.expiry if opt else None),
                side="BUY" if str(t.get("transactiontype")).upper() == "BUY" else "SELL",
                quantity=abs(int(float(t.get("fillsize") or 0))),
                price=float(t.get("fillprice") or 0.0),
                traded_at=_fill_time(today, t.get("filltime")), exchange=t.get("exchange")))
        return out

    async def estimate_margin(self, positions: list[Position]) -> MarginEstimate:
        legs = []
        for p in positions:
            if not p.instrument_key or "|" not in p.instrument_key:
                raise BrokerError(f"{p.trading_symbol}: margin needs an exchange|token key")
            ex, tok = p.instrument_key.split("|", 1)
            legs.append({"exchange": ex, "qty": abs(p.quantity), "price": 0,
                         "productType": "CARRYFORWARD", "token": tok,
                         "tradeType": "BUY" if p.quantity > 0 else "SELL"})
        data = await self.http.post_json(MARGIN, json={"positions": legs},
                                         headers=self._headers())
        d = data.get("data") or {}
        comps = {k: float(v) for k, v in (d.get("marginComponents") or {}).items()
                 if isinstance(v, (int, float))}
        return MarginEstimate(broker=self.broker, total=float(d.get("totalMarginRequired") or 0),
                              span=comps.get("spanMargin"),
                              exposure=comps.get("exposureMargin"), raw_components=comps)

    # ------------------------------------------------------------------ ticks

    async def subscribe_ticks(self, instrument_keys: list[str],
                              on_tick: TickCallback) -> TickSubscription:
        self._headers()  # fail fast if not connected
        token_list: dict[int, list[str]] = {}
        for key in dict.fromkeys(instrument_keys):
            ex, _, tok = key.partition("|")
            if ex not in EXCHANGE_TYPE or not tok:
                raise BrokerError(f"bad Angel One instrument key {key!r} (want NFO|<token>)")
            token_list.setdefault(EXCHANGE_TYPE[ex], []).append(tok)

        async def opener() -> tuple[str, dict[str, str]]:
            if self._jwt is None or self._feed is None or self._api_key is None:
                raise BrokerAuthError("Angel One session ended")
            return WS_URL, {
                "Authorization": f"Bearer {self._jwt.get_secret_value()}",
                "x-api-key": self._api_key.get_secret_value(),
                "x-client-code": self._client_code or "",
                "x-feed-token": self._feed.get_secret_value(),
            }

        async def on_open(ws) -> None:
            await ws.send(json.dumps({
                "correlationID": uuid.uuid4().hex[:10], "action": 1,
                "params": {"mode": self.tick_mode, "tokenList": [
                    {"exchangeType": ex, "tokens": toks} for ex, toks in token_list.items()]},
            }))

        async def on_message(frame) -> None:
            if not isinstance(frame, bytes):
                return
            now = cal.now_ist()
            t = parse_smartstream_tick(frame)
            ltt = datetime.fromtimestamp(t.exchange_ts_ms / 1000, tz=cal.IST) \
                if t.exchange_ts_ms else None
            self._record_tick_latency(ltt, now)
            await emit(on_tick, Tick(
                broker=self.broker,
                instrument_key=f"{EXCHANGE_NAME.get(t.exchange_type, t.exchange_type)}|{t.token}",
                ltp=t.ltp, ltt=ltt, close=t.close, volume=t.volume, oi=t.oi, received_at=now))

        task = asyncio.create_task(run_feed("angelone", opener, on_open, on_message,
                                            ping_text="ping", ping_every_s=30.0))
        return TickSubscription(task, list(instrument_keys))


async def _download_scrip_master() -> list[dict]:
    async with httpx.AsyncClient(timeout=60) as client:
        res = await client.get(SCRIP_MASTER_URL)
        res.raise_for_status()
        return res.json()


def _f(x) -> float | None:
    if x in (None, ""):
        return None
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def _pos(x) -> float | None:
    v = _f(x)
    return v if v is not None and v > 0 else None  # Angel sends -1 for non-options


def _s(x) -> str | None:
    return None if x in (None, "") else str(x)


def _angel_date(x) -> date | None:
    if not x:
        return None
    try:
        return datetime.strptime(str(x).title(), "%d%b%Y").date()
    except ValueError:
        return None


def _fill_time(day: date, hhmmss) -> datetime | None:
    if not hhmmss:
        return None
    try:
        t = datetime.strptime(str(hhmmss), "%H:%M:%S").time()
    except ValueError:
        return None
    return datetime.combine(day, t, tzinfo=cal.IST)
