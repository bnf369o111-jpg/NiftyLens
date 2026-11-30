"""Provider-agnostic market data models returned by every MarketDataProvider."""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from app.market.calendar import MarketStatus
from app.market.instruments import Exchange, Kind


class InstrumentOut(BaseModel):
    symbol: str
    name: str
    exchange: Exchange
    kind: Kind
    lot_size: int
    strike_step: float
    has_weekly: bool


class UnderlyingQuote(BaseModel):
    symbol: str
    spot: float
    prev_close: float
    change: float
    change_pct: float
    open: float
    high: float
    low: float
    futures: float | None = None
    timestamp: datetime


class OptionQuote(BaseModel):
    ltp: float
    change: float
    change_pct: float
    bid: float
    ask: float
    volume: int
    oi: int  # open interest in contracts (lots)
    oi_change: int
    iv: float  # annualised, percent (14.2 = 14.2%)
    delta: float
    gamma: float
    theta: float  # ₹ per day per unit
    vega: float  # ₹ per 1 vol point per unit
    rho: float
    moneyness: Literal["ITM", "ATM", "OTM"]


class ChainRow(BaseModel):
    strike: float
    ce: OptionQuote
    pe: OptionQuote


class OptionChain(BaseModel):
    symbol: str
    exchange: Exchange
    expiry: date
    expiries: list[date]
    lot_size: int
    strike_step: float
    spot: float
    spot_change: float
    spot_change_pct: float
    futures: float
    vix: float
    pcr: float
    max_pain: float
    atm_strike: float
    days_to_expiry: float
    risk_free_rate: float
    market_status: MarketStatus
    timestamp: datetime
    total_strikes: int
    rows: list[ChainRow]


class PcrPoint(BaseModel):
    timestamp: datetime
    spot: float
    pcr: float


class MarketStatusOut(BaseModel):
    status: MarketStatus
    provider: str
    timestamp: datetime
    open_time: str = "09:15"
    close_time: str = "15:30"
    timezone: str = "Asia/Kolkata"
