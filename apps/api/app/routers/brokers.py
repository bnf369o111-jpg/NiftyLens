"""Read-only BYOK broker API: connect a broker session, read chains/positions/trades, stream ticks.

There are no order endpoints here, by design. Credentials posted to /connect are validated by
hand so a validation error can never echo a secret back, used for the login exchange, and
dropped. Without a session every read falls back to EOD bhavcopy (or the simulator).
"""

from __future__ import annotations

import asyncio
import contextlib
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Body, HTTPException, Query, Request, WebSocket, status
from pydantic import TypeAdapter, ValidationError
from starlette.websockets import WebSocketDisconnect

from app.brokers.base import (
    BrokerAuthError,
    BrokerDataUnavailable,
    BrokerError,
    BrokerReadAdapter,
)
from app.brokers.bhavcopy import BhavcopyFallbackAdapter, EodInputs
from app.brokers.models import (
    BrokerInfo,
    Credentials,
    Position,
    SessionState,
    SessionStatus,
    Tick,
    Trade,
)
from app.brokers.registry import CATALOG
from app.brokers.sessions import BrokerSession, SessionStore
from app.core.entitlements import Tier, clamp_chain_strikes
from app.core.security import CurrentUser, OptionalUser, principal_from_cookies
from app.market.models import OptionChain
from app.routers.market import gate_chain

router = APIRouter(prefix="/api/v1", tags=["brokers (read-only)"])

_credentials = TypeAdapter(Credentials)
MAX_TICK_KEYS = 200


def _store(app) -> SessionStore:
    return app.state.broker_sessions


def _fallback(app) -> BhavcopyFallbackAdapter:
    return app.state.eod


async def _adapter(app, user_id: str | None) -> tuple[BrokerReadAdapter, bool]:
    """(adapter, is_live). Expired sessions are dropped on read."""
    if user_id:
        sess = await _store(app).get(user_id)
        if sess is not None:
            return sess.adapter, True
    return _fallback(app), False


def _broker_error(exc: BrokerError) -> HTTPException:
    if isinstance(exc, BrokerAuthError):
        return HTTPException(status.HTTP_400_BAD_REQUEST,
                             detail={"code": "BROKER_AUTH_FAILED", "message": str(exc)})
    if isinstance(exc, BrokerDataUnavailable):
        return HTTPException(status.HTTP_404_NOT_FOUND,
                             detail={"code": "NO_DATA", "message": str(exc)})
    return HTTPException(status.HTTP_502_BAD_GATEWAY,
                         detail={"code": "BROKER_ERROR", "message": str(exc)})


@router.get("/brokers", response_model=list[BrokerInfo])
async def catalog():
    """Supported brokers, the fields each one needs, and the read-only scopes used."""
    return CATALOG


@router.get("/brokers/session", response_model=SessionStatus)
async def session_status(request: Request, user: OptionalUser):
    adapter, live = await _adapter(request.app, user.id if user else None)
    if live and adapter.status is not None:
        return adapter.status.model_copy(update={"latency_ms": adapter.feed_latency_ms
                                                 or adapter.status.latency_ms})
    return _fallback(request.app).session_status()


@router.post("/brokers/connect", response_model=SessionStatus)
async def connect(request: Request, user: CurrentUser,
                  body: Annotated[dict[str, Any], Body(...)]):
    """Log in to a broker with the user's own keys. Starts a read-only session that ends at
    23:59 IST. The keys are used for this exchange only and are never stored or logged."""
    try:
        creds = _credentials.validate_python(body)
    except ValidationError as exc:
        # Field names and messages only: never the submitted values.
        errors = [{"loc": [str(p) for p in e["loc"]], "msg": e["msg"]} for e in exc.errors(
            include_input=False, include_context=False, include_url=False)]
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=errors) from None
    try:
        adapter = request.app.state.adapter_factory(creds.broker)
        status_ = await adapter.connect(creds)
    except BrokerError as exc:
        raise _broker_error(exc) from None
    finally:
        del creds, body
    await _store(request.app).put(BrokerSession(user_id=user.id, adapter=adapter,
                                                expires_at=status_.expires_at))
    return status_


@router.delete("/brokers/session", response_model=SessionStatus)
async def disconnect(request: Request, user: CurrentUser):
    await _store(request.app).drop(user.id)
    return _fallback(request.app).session_status()


@router.get("/brokers/chain/{symbol}", response_model=OptionChain)
async def chain(
    symbol: str, request: Request, user: OptionalUser,
    expiry: date | None = None,
    strikes: int | None = Query(None, ge=1, le=200, description="Strikes each side of ATM"),
    r: float | None = Query(None, ge=0, le=100, description="EOD mode: risk-free rate, %"),
    q: float | None = Query(None, ge=0, le=100, description="EOD mode: dividend yield, %"),
    iv: float | None = Query(None, gt=0, le=500, description="EOD mode: flat IV override, %"),
    spot: float | None = Query(None, gt=0, description="EOD mode: spot override"),
):
    """Option chain from the user's broker, or EOD bhavcopy when none is connected.
    Free plan: ATM ± 5 strikes, Greeks hidden (same gating as /chain)."""
    tier = user.effective_tier if user else Tier.FREE
    n = clamp_chain_strikes(tier, strikes)
    adapter, live = await _adapter(request.app, user.id if user else None)
    try:
        if live:
            snap = await adapter.get_option_chain(symbol, expiry, n)
        else:
            snap = await _fallback(request.app).get_option_chain(
                symbol, expiry, n, EodInputs(risk_free_rate=r, dividend_yield=q, iv=iv, spot=spot))
    except BrokerError as exc:
        raise _broker_error(exc) from None
    except ValueError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(exc)) from None
    return gate_chain(snap, tier)


@router.get("/brokers/positions", response_model=list[Position])
async def positions(request: Request, user: CurrentUser):
    adapter, _ = await _adapter(request.app, user.id)
    try:
        return await adapter.get_open_positions()
    except BrokerError as exc:
        raise _broker_error(exc) from None


@router.get("/brokers/tradebook", response_model=list[Trade])
async def tradebook(request: Request, user: CurrentUser):
    adapter, _ = await _adapter(request.app, user.id)
    try:
        return await adapter.get_tradebook()
    except BrokerError as exc:
        raise _broker_error(exc) from None


@router.websocket("/ws/brokers/ticks")
async def ticks(ws: WebSocket, keys: str = ""):
    """Unified live LTP stream: `?keys=NSE_FO|43885,NSE_FO|43886`. Sends normalized Tick JSON."""
    await ws.accept()
    user = principal_from_cookies(ws.cookies)
    wanted = [k for k in dict.fromkeys(x.strip() for x in keys.split(",")) if k][:MAX_TICK_KEYS]
    if not wanted:
        await ws.close(code=4400, reason="keys required")
        return
    adapter, live = await _adapter(ws.app, user.id if user else None)
    queue: asyncio.Queue[Tick] = asyncio.Queue(maxsize=5000)

    def on_tick(t: Tick) -> None:
        with contextlib.suppress(asyncio.QueueFull):
            queue.put_nowait(t)

    try:
        sub = await adapter.subscribe_ticks(wanted, on_tick)
    except BrokerError as exc:
        await ws.close(code=4502, reason=str(exc)[:120])
        return
    state = SessionState.CONNECTED if live else SessionState.FALLBACK
    try:
        await ws.send_json({"type": "status", "state": state, "keys": wanted})
        while True:
            t = await queue.get()
            await ws.send_json({"type": "tick", **t.model_dump(mode="json")})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        await sub.close()
