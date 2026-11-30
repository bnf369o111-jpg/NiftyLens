from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import db
from app.config import get_settings
from app.market.factory import build_provider
from app.routers import account, market, strategy


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    app.state.market = build_provider(settings)
    await app.state.market.start()
    yield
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


@app.get("/health", tags=["meta"])
async def health():
    return {"status": "ok", "provider": app.state.market.name, "database": db.ping()}
