"""Reconnecting WebSocket loop shared by the broker tick feeds."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from app.brokers.base import BrokerAuthError

log = logging.getLogger("niftylens.brokers.feed")

# Returns (url, headers). Called on every (re)connect so short-lived feed URLs are refreshed.
Opener = Callable[[], Awaitable[tuple[str, dict[str, str]]]]


async def run_feed(name: str, opener: Opener,
                   on_open: Callable[[ClientConnection], Awaitable[None]],
                   on_message: Callable[[Any], Awaitable[None]], *,
                   ping_text: str | None = None, ping_every_s: float = 30.0,
                   max_backoff_s: float = 30.0) -> None:
    """Connect, subscribe, pump frames; reconnect with exponential backoff until cancelled.

    Stops for good on an auth failure (the daily token is gone; the user must reconnect)."""
    backoff = 1.0
    while True:
        try:
            url, headers = await opener()
            async with connect(url, additional_headers=headers, open_timeout=10,
                               max_size=2 ** 22) as ws:
                await on_open(ws)
                backoff = 1.0
                pinger = asyncio.create_task(_pinger(ws, ping_text, ping_every_s)) \
                    if ping_text else None
                try:
                    async for frame in ws:
                        if ping_text and frame == "pong":
                            continue
                        await on_message(frame)
                finally:
                    if pinger:
                        pinger.cancel()
        except asyncio.CancelledError:
            raise
        except BrokerAuthError:
            log.warning("%s feed: session rejected, stopping", name)
            return
        except InvalidStatus as exc:
            if exc.response.status_code in (401, 403):
                log.warning("%s feed: session rejected (%s), stopping", name,
                            exc.response.status_code)
                return
            log.info("%s feed: handshake HTTP %s", name, exc.response.status_code)
        except (ConnectionClosed, OSError, TimeoutError) as exc:
            log.info("%s feed dropped (%s)", name, type(exc).__name__)
        except Exception as exc:  # noqa: BLE001 - keep the feed alive on a bad frame
            log.warning("%s feed error (%s)", name, type(exc).__name__)
        await asyncio.sleep(backoff)
        backoff = min(backoff * 2, max_backoff_s)


async def _pinger(ws: ClientConnection, text: str, every: float) -> None:
    while True:
        await asyncio.sleep(every)
        await ws.send(text)
