import asyncio
from datetime import date
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    WebSocket,
    WebSocketDisconnect,
)

from app.core.entitlements import Feature, Tier, clamp_chain_strikes, is_pro, limits_for
from app.core.security import OptionalUser, Principal, principal_from_cookies, require_pro
from app.market import calendar as cal
from app.market.models import (
    ChainAccess,
    InstrumentOut,
    MarketStatusOut,
    OptionChain,
    PcrPoint,
    UnderlyingQuote,
)
from app.market.provider import MarketDataError, MarketDataProvider

OiAnalyticsUser = Annotated[Principal, Depends(require_pro(Feature.OI_ANALYTICS))]

router = APIRouter(prefix="/api/v1", tags=["market"])


def provider(request: Request) -> MarketDataProvider:
    return request.app.state.market


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except MarketDataError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.get("/market/status", response_model=MarketStatusOut)
async def market_status(request: Request):
    return MarketStatusOut(status=cal.market_status(), provider=provider(request).name,
                           timestamp=cal.now_ist())


@router.get("/instruments", response_model=list[InstrumentOut])
async def instruments(request: Request):
    return provider(request).instruments()


@router.get("/expiries/{symbol}", response_model=list[date])
async def expiries(symbol: str, request: Request):
    return _call(provider(request).expiries, symbol)


@router.get("/quote/{symbol}", response_model=UnderlyingQuote)
async def quote(symbol: str, request: Request):
    return _call(provider(request).quote, symbol)


@router.get("/vix")
async def vix(request: Request):
    return {"symbol": "INDIAVIX", "value": provider(request).vix(), "timestamp": cal.now_ist()}


@router.get("/chain/{symbol}", response_model=OptionChain)
async def chain(
    symbol: str,
    request: Request,
    user: OptionalUser,
    expiry: date | None = None,
    strikes: int | None = Query(None, ge=1, le=200, description="Strikes each side of ATM"),
):
    tier = user.effective_tier if user else Tier.FREE
    snap = _call(provider(request).option_chain, symbol, expiry, clamp_chain_strikes(tier, strikes))
    return gate_chain(snap, tier)


def gate_chain(snap: OptionChain, tier: Tier) -> OptionChain:
    """Free plan: strikes already capped by the caller; Greeks are blanked out here."""
    pro = is_pro(tier)
    access = ChainAccess(
        tier=tier.value,
        strikes_each_side_cap=limits_for(tier).chain_strikes_each_side,
        greeks_hidden=not pro,
    )
    if pro:
        return snap.model_copy(update={"access": access})
    hidden = {"delta": None, "gamma": None, "theta": None, "vega": None, "rho": None}
    rows = [
        r.model_copy(update={"ce": r.ce.model_copy(update=hidden), "pe": r.pe.model_copy(update=hidden)})
        for r in snap.rows
    ]
    return snap.model_copy(update={"rows": rows, "access": access})


@router.get("/pcr-history/{symbol}", response_model=list[PcrPoint])
async def pcr_history(
    symbol: str,
    request: Request,
    _user: OiAnalyticsUser,
):
    """Intraday PCR trend (Pro)."""
    return _call(provider(request).pcr_history, symbol)


@router.websocket("/ws/chain/{symbol}")
async def chain_stream(ws: WebSocket, symbol: str, expiry: date | None = None,
                       strikes: int | None = None):
    """Pushes a fresh chain snapshot every tick."""
    await ws.accept()
    user = principal_from_cookies(ws.cookies)
    tier = user.effective_tier if user else Tier.FREE
    strikes = clamp_chain_strikes(tier, strikes)
    market: MarketDataProvider = ws.app.state.market
    interval = getattr(getattr(market, "settings", None), "mock_tick_ms", 1000) / 1000
    try:
        while True:
            try:
                snap = gate_chain(market.option_chain(symbol, expiry, strikes), tier)
            except MarketDataError as e:
                await ws.send_json({"error": str(e)})
                await ws.close(code=1008)
                return
            await ws.send_text(snap.model_dump_json())
            await asyncio.sleep(interval)
    except WebSocketDisconnect:
        return
