import asyncio
import contextlib
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import db
from app.brokers.bhavcopy import BhavcopyFallbackAdapter, BhavcopyStore
from app.brokers.registry import default_factory
from app.brokers.sessions import SessionStore, install_log_redaction, sweeper
from app.config import get_settings
from app.market.factory import build_provider
from app.routers import account, brokers, market, strategy


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    install_log_redaction()
    app.state.market = build_provider(settings)
    await app.state.market.start()
    # Read-only BYOK broker sessions (in memory, die at 23:59 IST) and the no-broker fallback.
    app.state.broker_sessions = SessionStore()
    app.state.adapter_factory = default_factory
    app.state.eod = BhavcopyFallbackAdapter(BhavcopyStore(Path(settings.bhavcopy_dir)),
                                            simulator=app.state.market)
    sweep = asyncio.create_task(sweeper(app.state.broker_sessions))
    yield
    sweep.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await sweep
    await app.state.broker_sessions.clear()
    await app.state.market.stop()


app = FastAPI(title="NiftyLens API", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(market.router)
app.include_router(account.router)
app.include_router(strategy.router)
app.include_router(brokers.router)


@app.get("/health", tags=["meta"])
async def health():
    return {"status": "ok", "provider": app.state.market.name, "database": db.ping()}
