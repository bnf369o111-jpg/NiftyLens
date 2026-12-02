"""BrokerReadAdapter: the one read-only interface every broker integration implements.

Read-only by construction, in three layers:
  1. The interface has no order methods. There is nothing to place, modify or cancel.
  2. Adapters reach their broker only through `ReadOnlyHttp`, which refuses any method + path
     pair not on the adapter's explicit allowlist. Order endpoints are never on it.
  3. A test (tests/test_brokers_readonly.py) fails if an adapter grows an order-like method or
     an allowlist entry that points at an order write endpoint.

Credentials arrive once in `connect()`, are used in memory for the login/token exchange and
then dropped. Only the broker's daily session token is kept, inside the adapter instance, until
23:59 IST (see sessions.py). Nothing here logs request headers or bodies.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Iterable
from datetime import date, datetime

import httpx

from app.brokers.models import (
    BrokerId,
    MarginEstimate,
    Position,
    SessionStatus,
    Tick,
    Trade,
)
from app.market.models import OptionChain

log = logging.getLogger("niftylens.brokers")

TickCallback = Callable[[Tick], Awaitable[None] | None]


class BrokerError(Exception):
    """Upstream failure. Messages are safe to show and never contain credentials."""


class BrokerAuthError(BrokerError):
    """Login rejected or session token expired."""


class BrokerDataUnavailable(BrokerError):
    """The adapter has no data for this request (e.g. no bhavcopy ingested yet)."""


class ReadOnlyViolation(RuntimeError):
    """An adapter tried to call an endpoint outside its read-only allowlist."""


class ReadOnlyHttp:
    """httpx wrapper that only lets through allowlisted (METHOD, path) pairs.

    `allow` holds exact paths. A few broker *read* APIs are POSTs (Angel One quotes, Upstox token
    exchange), so POST is allowed only where listed. Latency of the last call is recorded.
    """

    def __init__(self, base_url: str, allow: Iterable[tuple[str, str]], *,
                 timeout: float = 10.0, transport: httpx.AsyncBaseTransport | None = None,
                 headers: dict[str, str] | None = None) -> None:
        self.allow = frozenset((m.upper(), p) for m, p in allow)
        self._client = httpx.AsyncClient(base_url=base_url, timeout=timeout, transport=transport,
                                         headers=headers or {})
        self.last_latency_ms: float | None = None

    def check(self, method: str, path: str) -> None:
        if (method.upper(), path) not in self.allow:
            raise ReadOnlyViolation(f"{method.upper()} {path} is not an allowlisted read endpoint")

    async def request(self, method: str, path: str, **kwargs) -> httpx.Response:
        self.check(method, path)
        start = time.perf_counter()
        try:
            res = await self._client.request(method.upper(), path, **kwargs)
        except httpx.HTTPError as exc:
            # Only the exception type: httpx messages can echo URLs with query parameters.
            raise BrokerError(f"network error calling broker ({type(exc).__name__})") from None
        self.last_latency_ms = round((time.perf_counter() - start) * 1000, 1)
        log.debug("broker %s %s -> %s in %sms", method.upper(), path, res.status_code,
                  self.last_latency_ms)
        if res.status_code in (401, 403):
            raise BrokerAuthError("broker rejected the session; reconnect from the Broker Hub")
        if res.status_code >= 400:
            raise BrokerError(f"broker returned HTTP {res.status_code} for {path}")
        return res

    async def get_json(self, path: str, **kwargs) -> dict:
        return (await self.request("GET", path, **kwargs)).json()

    async def post_json(self, path: str, **kwargs) -> dict:
        return (await self.request("POST", path, **kwargs)).json()

    async def aclose(self) -> None:
        await self._client.aclose()


class TickSubscription:
    """Handle returned by `subscribe_ticks`. Cancel with `await sub.close()`."""

    def __init__(self, task: asyncio.Task | None, keys: list[str]) -> None:
        self._task = task
        self.keys = keys

    @property
    def active(self) -> bool:
        return self._task is not None and not self._task.done()

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._task
            self._task = None


async def emit(callback: TickCallback, tick: Tick) -> None:
    result = callback(tick)
    if asyncio.iscoroutine(result):
        await result


class BrokerReadAdapter(ABC):
    """Normalized read-only market data + portfolio access for one user's broker session."""

    broker: BrokerId

    def __init__(self) -> None:
        self.status: SessionStatus | None = None
        self.feed_latency_ms: float | None = None

    @abstractmethod
    async def connect(self, credentials) -> SessionStatus:
        """Log in / exchange tokens. Returns the ephemeral session status and login latency.

        Implementations must not keep `credentials` after this returns."""

    @abstractmethod
    async def get_option_chain(self, symbol: str, expiry: date | None = None,
                               strikes: int | None = None) -> OptionChain:
        """Normalized chain: LTP, OI, Chg OI, volume, bid/ask, IV and BSM Greeks per strike.

        IV is solved from LTP with the shared BSM engine (not taken from the broker) so every
        source is computed the same way. `strikes` limits rows to ATM ± n."""

    @abstractmethod
    async def subscribe_ticks(self, instrument_keys: list[str],
                              on_tick: TickCallback) -> TickSubscription:
        """Stream live LTP updates for broker instrument keys ("NSE_FO|43885")."""

    @abstractmethod
    async def get_open_positions(self) -> list[Position]: ...

    @abstractmethod
    async def get_tradebook(self) -> list[Trade]: ...

    async def estimate_margin(self, positions: list[Position]) -> MarginEstimate:
        """Optional: broker margin calculator for a hypothetical position set."""
        raise NotImplementedError(f"{self.broker} has no margin calculator adapter")

    async def disconnect(self) -> None:
        """Drop the session token and close sockets/clients."""

    def _record_tick_latency(self, ltt: datetime | None, received: datetime) -> None:
        if ltt is not None:
            self.feed_latency_ms = max(0.0, round((received - ltt).total_seconds() * 1000, 1))
