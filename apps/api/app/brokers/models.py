"""Normalized, broker-agnostic schemas for the read-only BYOK layer.

Every adapter maps its broker's payloads onto these models, so the frontend never sees a
broker-specific shape. Option chains reuse `app.market.models.OptionChain`, the same model the
mock engine returns, so the existing chain UI works unchanged on live broker data.

Credentials use `SecretStr` and hide their inputs from validation errors: a secret must never
appear in a log line, an exception message, or an HTTP error body.
"""

from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator


class BrokerId(StrEnum):
    UPSTOX = "upstox"
    ANGELONE = "angelone"
    BREEZE = "breeze"  # ICICI Direct Breeze: planned, not implemented yet
    BHAVCOPY = "bhavcopy"  # no broker: free NSE EOD data (or the simulator in development)


class SessionState(StrEnum):
    CONNECTED = "CONNECTED"
    EXPIRED = "EXPIRED"
    DISCONNECTED = "DISCONNECTED"
    ERROR = "ERROR"
    FALLBACK = "FALLBACK"  # no broker session; serving EOD bhavcopy (or simulated) data


class FeedKind(StrEnum):
    LIVE = "LIVE"  # broker WebSocket ticks
    EOD = "EOD"  # NSE F&O bhavcopy, previous close
    SIMULATED = "SIMULATED"  # mock engine, when no bhavcopy has been ingested yet


class SessionStatus(BaseModel):
    broker: BrokerId
    state: SessionState
    feed: FeedKind
    connected_at: datetime | None = None
    # Hard cut-off at 23:59 IST on the day of login (earlier if the broker's token dies first).
    expires_at: datetime | None = None
    # Round trip of the login/token exchange, then refreshed from tick timestamps.
    latency_ms: float | None = None
    # Display-only hint such as "client ••42"; never a key or token.
    account_hint: str | None = None
    message: str | None = None
    # Always true. The API exposes no order placement, modification or cancellation.
    read_only: Literal[True] = True
    data_as_of: datetime | None = None


class Tick(BaseModel):
    """One live price update. `instrument_key` is "<SEGMENT>|<broker id>", e.g. NSE_FO|43885."""

    broker: BrokerId
    instrument_key: str
    ltp: float
    ltt: datetime | None = None  # exchange last-trade time
    close: float | None = None  # previous close
    volume: int | None = None
    oi: float | None = None
    received_at: datetime


OptionKind = Literal["CE", "PE"]


class Position(BaseModel):
    broker: BrokerId
    instrument_key: str | None
    trading_symbol: str
    underlying: str | None = None
    option_type: OptionKind | None = None  # None for futures/equity
    strike: float | None = None
    expiry: date | None = None
    product: str | None = None
    quantity: int  # signed units: + long, - short
    avg_price: float
    ltp: float | None = None
    realised_pnl: float = 0.0
    unrealised_pnl: float = 0.0


class Trade(BaseModel):
    broker: BrokerId
    trade_id: str
    order_id: str | None = None  # the broker's reference, for journaling only
    instrument_key: str | None
    trading_symbol: str
    underlying: str | None = None
    option_type: OptionKind | None = None
    strike: float | None = None
    expiry: date | None = None
    side: Literal["BUY", "SELL"]
    quantity: int  # units, always positive
    price: float
    traded_at: datetime | None = None
    exchange: str | None = None


class MarginEstimate(BaseModel):
    """Broker margin calculator output (read-only: nothing is placed)."""

    broker: BrokerId
    total: float
    span: float | None = None
    exposure: float | None = None
    raw_components: dict[str, float] = Field(default_factory=dict)


# --------------------------------------------------------------------------- credentials

_SECRET_CFG = ConfigDict(hide_input_in_errors=True, extra="forbid", str_strip_whitespace=True)


class UpstoxCredentials(BaseModel):
    """OAuth 2: the browser sends the user to Upstox, which redirects back with `auth_code`.

    The secret is used once, in memory, to exchange that code for the day's access token."""

    model_config = _SECRET_CFG
    broker: Literal[BrokerId.UPSTOX] = BrokerId.UPSTOX
    api_key: str = Field(min_length=4, max_length=128)
    api_secret: SecretStr = Field(min_length=4, max_length=256)
    redirect_uri: str = Field(min_length=8, max_length=512)
    auth_code: SecretStr = Field(min_length=4, max_length=512)


class AngelOneCredentials(BaseModel):
    """SmartAPI login: client code + MPIN + the 6-digit TOTP shown in the user's authenticator."""

    model_config = _SECRET_CFG
    broker: Literal[BrokerId.ANGELONE] = BrokerId.ANGELONE
    api_key: SecretStr = Field(min_length=4, max_length=128)
    client_code: str = Field(min_length=2, max_length=32)
    pin: SecretStr = Field(min_length=4, max_length=12)
    totp: SecretStr

    @field_validator("totp")
    @classmethod
    def _six_digits(cls, v: SecretStr) -> SecretStr:
        raw = v.get_secret_value().strip()
        if not (len(raw) == 6 and raw.isdigit()):
            raise ValueError("TOTP must be the 6-digit code from your authenticator app")
        return SecretStr(raw)


Credentials = Annotated[UpstoxCredentials | AngelOneCredentials, Field(discriminator="broker")]


class BrokerField(BaseModel):
    name: str
    label: str
    secret: bool
    hint: str | None = None


class BrokerInfo(BaseModel):
    id: BrokerId
    name: str
    available: bool
    auth: Literal["oauth", "totp", "none"]
    fields: list[BrokerField]
    feed: str
    read_scopes: list[str]
    docs_url: str | None = None
    note: str | None = None
