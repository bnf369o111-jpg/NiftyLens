"""Ephemeral, in-memory broker sessions that die at 23:59 IST.

One session per signed-in user. A session holds the adapter instance, and the adapter holds the
broker's daily access token as a SecretStr. Nothing is written to the database, disk or logs.
API keys and secrets are never stored here at all: they are used during `connect()` and dropped.

Indian broker tokens are daily (they all die overnight anyway), so the hard cut-off is 23:59 IST
on the day of login. A login after 23:59 lasts until 23:59 the next day.

Memory is per process. Running several API workers needs sticky sessions or a shared store
(Redis with EXPIREAT on the same cut-off); `SessionStore` is the seam for that.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta

from app.brokers.base import BrokerReadAdapter, TickSubscription
from app.market import calendar as cal

CUTOFF_IST = time(23, 59)


def session_expiry(now: datetime | None = None) -> datetime:
    """Next 23:59:00 IST at or after `now`."""
    now = (now or cal.now_ist()).astimezone(cal.IST)
    cut = datetime.combine(now.date(), CUTOFF_IST, tzinfo=cal.IST)
    return cut if now < cut else cut + timedelta(days=1)


@dataclass
class BrokerSession:
    user_id: str
    adapter: BrokerReadAdapter
    expires_at: datetime
    subscriptions: list[TickSubscription] = field(default_factory=list)

    def expired(self, now: datetime | None = None) -> bool:
        return (now or cal.now_ist()) >= self.expires_at


class SessionStore:
    def __init__(self) -> None:
        self._sessions: dict[str, BrokerSession] = {}
        self._lock = asyncio.Lock()

    async def put(self, session: BrokerSession) -> None:
        async with self._lock:
            old = self._sessions.pop(session.user_id, None)
            self._sessions[session.user_id] = session
        if old is not None and old.adapter is not session.adapter:
            await _close(old)

    async def get(self, user_id: str, now: datetime | None = None) -> BrokerSession | None:
        async with self._lock:
            sess = self._sessions.get(user_id)
            if sess is None or not sess.expired(now):
                return sess
            self._sessions.pop(user_id, None)
        await _close(sess)
        return None

    async def drop(self, user_id: str) -> bool:
        async with self._lock:
            sess = self._sessions.pop(user_id, None)
        if sess is not None:
            await _close(sess)
        return sess is not None

    async def sweep(self, now: datetime | None = None) -> int:
        """Close every expired session. Called every minute by the API's background task."""
        async with self._lock:
            dead = [u for u, s in self._sessions.items() if s.expired(now)]
            gone = [self._sessions.pop(u) for u in dead]
        for s in gone:
            await _close(s)
        return len(gone)

    async def clear(self) -> None:
        async with self._lock:
            gone, self._sessions = list(self._sessions.values()), {}
        for s in gone:
            await _close(s)

    def __len__(self) -> int:
        return len(self._sessions)


async def _close(sess: BrokerSession) -> None:
    for sub in sess.subscriptions:
        await sub.close()
    with contextlib.suppress(Exception):
        await sess.adapter.disconnect()


async def sweeper(store: SessionStore, every_s: float = 60.0) -> None:
    while True:
        await asyncio.sleep(every_s)
        await store.sweep()


# --------------------------------------------------------------------------- log redaction

_PATTERNS = [
    re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._\-]+"),
    re.compile(r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]+"),  # JWTs
    re.compile(r"(?i)((?:api_?key|api_?secret|client_secret|secret|[a-z_]*token|password|"
               r"m?pin|totp|code|x-privatekey)[\"']?\s*[:=]\s*[\"']?)"
               r"[^\s\"'&,}]+"),
]


def redact(text: str) -> str:
    out = _PATTERNS[0].sub(r"\1[REDACTED]", text)
    out = _PATTERNS[1].sub("[REDACTED_JWT]", out)
    return _PATTERNS[2].sub(r"\1[REDACTED]", out)


class RedactingFilter(logging.Filter):
    """Belt and braces: scrubs tokens and secrets from any log record before it is emitted."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # noqa: BLE001 - a broken format string must not leak args either
            msg = str(record.msg)
        record.msg, record.args = redact(msg), None
        return True


def install_log_redaction() -> None:
    filt = RedactingFilter()
    for name in ("", "uvicorn", "uvicorn.access", "uvicorn.error", "httpx", "httpcore",
                 "websockets", "niftylens"):
        logger = logging.getLogger(name)
        if not any(isinstance(f, RedactingFilter) for f in logger.filters):
            logger.addFilter(filt)
        for h in logger.handlers:
            if not any(isinstance(f, RedactingFilter) for f in h.filters):
                h.addFilter(filt)
