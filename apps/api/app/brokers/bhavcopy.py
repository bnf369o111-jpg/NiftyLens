"""Fallback mode: no broker connected.

Serves option chains from the free official NSE F&O bhavcopy (end of day, UDiFF format), with
user-editable BSM inputs (rate, dividend yield, flat IV override, spot override). If no bhavcopy
has been ingested yet (fresh dev machine), it falls back to the simulated market so the app is
always usable; the session status says which one is active.

Ingest a day's file (the 6:30 PM IST cron will call the same thing):
    uv run python -m app.brokers.bhavcopy --date 2026-12-01
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import io
import zipfile
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time
from pathlib import Path

import httpx
from pydantic import BaseModel, Field

from app.brokers.base import (
    BrokerDataUnavailable,
    BrokerReadAdapter,
    TickCallback,
    TickSubscription,
    emit,
)
from app.brokers.models import (
    BrokerId,
    FeedKind,
    Position,
    SessionState,
    SessionStatus,
    Tick,
    Trade,
)
from app.brokers.normalize import RawQuote, RawStrike, build_chain
from app.config import get_settings
from app.market import calendar as cal
from app.market.models import OptionChain
from app.market.provider import MarketDataProvider

UDIFF_URL = ("https://nsearchives.nseindia.com/content/fo/"
             "BhavCopy_NSE_FO_0_0_0_{ymd}_F_0000.csv.zip")
OPTION_TYPES = {"IDO", "STO"}  # index / stock options
FUTURE_TYPES = {"IDF", "STF"}
EOD_CLOSE = time(15, 30)


@dataclass(frozen=True)
class BhavRow:
    trade_date: date
    instrument: str  # IDO, STO, IDF, STF
    instrument_id: str  # exchange token
    symbol: str
    expiry: date
    strike: float | None
    option_type: str | None  # CE / PE
    open: float
    high: float
    low: float
    close: float
    settle: float
    prev_close: float
    underlying: float | None
    oi: int  # units
    oi_change: int  # units
    volume: int  # units traded
    lot_size: int


def _num(x: str | None) -> float:
    try:
        return float(x) if x not in (None, "") else 0.0
    except ValueError:
        return 0.0


def parse_udiff(text: str) -> list[BhavRow]:
    """Parse the UDiFF F&O bhavcopy CSV (July 2024 onwards). Options and futures only."""
    rows = []
    for r in csv.DictReader(io.StringIO(text.lstrip("﻿"))):
        r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
        kind = r.get("FinInstrmTp", "")
        if kind not in OPTION_TYPES | FUTURE_TYPES:
            continue
        try:
            rows.append(BhavRow(
                trade_date=date.fromisoformat(r["TradDt"]), instrument=kind,
                instrument_id=r.get("FinInstrmId", ""), symbol=r["TckrSymb"].upper(),
                expiry=date.fromisoformat(r["XpryDt"]),
                strike=_num(r.get("StrkPric")) or None if kind in OPTION_TYPES else None,
                option_type=r.get("OptnTp") or None if kind in OPTION_TYPES else None,
                open=_num(r.get("OpnPric")), high=_num(r.get("HghPric")), low=_num(r.get("LwPric")),
                close=_num(r.get("ClsPric")), settle=_num(r.get("SttlmPric")),
                prev_close=_num(r.get("PrvsClsgPric")),
                underlying=_num(r.get("UndrlygPric")) or None,
                oi=int(_num(r.get("OpnIntrst"))), oi_change=int(_num(r.get("ChngInOpnIntrst"))),
                volume=int(_num(r.get("TtlTradgVol"))),
                lot_size=int(_num(r.get("NewBrdLotQty"))) or 1))
        except (KeyError, ValueError):
            continue
    return rows


class BhavcopyStore:
    """Bhavcopy CSVs cached on disk as fo_YYYYMMDD.csv; parsed lazily and kept in memory."""

    def __init__(self, directory: str | Path) -> None:
        self.dir = Path(directory)
        self._cache: tuple[date, list[BhavRow]] | None = None

    def path_for(self, d: date) -> Path:
        return self.dir / f"fo_{d:%Y%m%d}.csv"

    def dates(self) -> list[date]:
        if not self.dir.is_dir():
            return []
        out = []
        for p in self.dir.glob("fo_*.csv"):
            try:
                out.append(datetime.strptime(p.stem[3:], "%Y%m%d").date())
            except ValueError:
                continue
        return sorted(out)

    def latest(self) -> tuple[date, list[BhavRow]] | None:
        ds = self.dates()
        if not ds:
            return None
        if self._cache is None or self._cache[0] != ds[-1]:
            self._cache = (ds[-1], parse_udiff(self.path_for(ds[-1]).read_text()))
        return self._cache

    def save(self, d: date, csv_text: str) -> Path:
        self.dir.mkdir(parents=True, exist_ok=True)
        p = self.path_for(d)
        p.write_text(csv_text)
        self._cache = None
        return p


async def download(d: date, *, transport: httpx.AsyncBaseTransport | None = None) -> str:
    """Fetch one trading day's UDiFF F&O bhavcopy and return the CSV text."""
    url = UDIFF_URL.format(ymd=f"{d:%Y%m%d}")
    headers = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) NiftyLens-EOD/1.0",
               "Accept": "application/zip,*/*", "Referer": "https://www.nseindia.com/"}
    async with httpx.AsyncClient(timeout=60, headers=headers, transport=transport,
                                 follow_redirects=True) as client:
        res = await client.get(url)
    if res.status_code == 404:
        raise BrokerDataUnavailable(f"NSE has no F&O bhavcopy for {d} (holiday or not out yet)")
    res.raise_for_status()
    with zipfile.ZipFile(io.BytesIO(res.content)) as zf:
        name = next(n for n in zf.namelist() if n.lower().endswith(".csv"))
        return zf.read(name).decode("utf-8", errors="replace")


class EodInputs(BaseModel):
    """User-editable BSM inputs for EOD mode. Percent units, like the rest of the API."""

    risk_free_rate: float | None = Field(None, ge=0, le=100)
    dividend_yield: float | None = Field(None, ge=0, le=100)
    iv: float | None = Field(None, gt=0, le=500, description="Flat IV override, percent")
    spot: float | None = Field(None, gt=0, description="Spot override")


class BhavcopyFallbackAdapter(BrokerReadAdapter):
    broker = BrokerId.BHAVCOPY

    def __init__(self, store: BhavcopyStore, simulator: MarketDataProvider | None = None) -> None:
        super().__init__()
        self.store = store
        self.simulator = simulator

    def _status(self) -> SessionStatus:
        latest = self.store.latest()
        if latest is not None:
            d = latest[0]
            return SessionStatus(
                broker=self.broker, state=SessionState.FALLBACK, feed=FeedKind.EOD,
                data_as_of=datetime.combine(d, EOD_CLOSE, tzinfo=cal.IST),
                message=f"No broker connected. Showing NSE F&O bhavcopy for {d:%d %b %Y}.")
        return SessionStatus(
            broker=self.broker, state=SessionState.FALLBACK, feed=FeedKind.SIMULATED,
            message="No broker connected and no bhavcopy ingested yet. Showing the simulator.")

    async def connect(self, credentials=None) -> SessionStatus:
        self.status = self._status()
        return self.status

    def session_status(self) -> SessionStatus:
        return self._status()

    async def get_option_chain(self, symbol: str, expiry: date | None = None,
                               strikes: int | None = None,
                               inputs: EodInputs | None = None) -> OptionChain:
        inputs = inputs or EodInputs()
        latest = self.store.latest()
        if latest is None:
            if self.simulator is None:
                raise BrokerDataUnavailable("no bhavcopy ingested yet")
            return self.simulator.option_chain(symbol, expiry, strikes)
        day, rows = latest
        sym = symbol.upper()
        opts = [r for r in rows if r.symbol == sym and r.instrument in OPTION_TYPES]
        if not opts:
            raise BrokerDataUnavailable(f"bhavcopy for {day} has no options on {sym}")
        expiries = sorted({r.expiry for r in opts if r.expiry >= day})
        expiry = expiry or (expiries[0] if expiries else None)
        legs = [r for r in opts if r.expiry == expiry]
        if not legs:
            raise BrokerDataUnavailable(f"bhavcopy for {day} has no {sym} expiry {expiry}")

        futs = sorted((r for r in rows if r.symbol == sym and r.instrument in FUTURE_TYPES),
                      key=lambda r: r.expiry)
        spot = inputs.spot or next((r.underlying for r in legs if r.underlying), None) \
            or (futs[0].close if futs else None)
        if not spot:
            raise BrokerDataUnavailable(f"bhavcopy has no underlying price for {sym}")

        by_strike: dict[float, dict[str, RawQuote]] = defaultdict(dict)
        for r in legs:
            px = r.close or r.settle
            by_strike[float(r.strike or 0)][r.option_type or "CE"] = RawQuote(
                ltp=px, close=r.prev_close or None, volume=r.volume, oi=r.oi,
                prev_oi=r.oi - r.oi_change, instrument_key=f"NSE_FO|{r.instrument_id}")
        raw = [RawStrike(k, v.get("CE", RawQuote()), v.get("PE", RawQuote()))
               for k, v in by_strike.items() if k > 0]
        r_ = get_settings().risk_free_rate if inputs.risk_free_rate is None \
            else inputs.risk_free_rate / 100
        q_ = None if inputs.dividend_yield is None else inputs.dividend_yield / 100
        return build_chain(
            symbol=sym, expiry=expiry, spot=spot, rows=raw,
            now=datetime.combine(day, EOD_CLOSE, tzinfo=cal.IST), r=r_, q=q_,
            expiries=expiries, futures=futs[0].close if futs else None, strikes=strikes,
            iv_override=None if inputs.iv is None else inputs.iv / 100,
            lot_size=legs[0].lot_size)

    async def subscribe_ticks(self, instrument_keys: list[str],
                              on_tick: TickCallback) -> TickSubscription:
        """EOD has no stream: emits each key's closing price once."""
        latest = self.store.latest()

        async def once() -> None:
            if latest is None:
                return
            day, rows = latest
            by_id = {f"NSE_FO|{r.instrument_id}": r for r in rows}
            ts = datetime.combine(day, EOD_CLOSE, tzinfo=cal.IST)
            for key in instrument_keys:
                if (r := by_id.get(key)) is not None:
                    await emit(on_tick, Tick(broker=self.broker, instrument_key=key,
                                             ltp=r.close or r.settle, ltt=ts,
                                             close=r.prev_close or None, volume=r.volume,
                                             oi=r.oi, received_at=cal.now_ist()))

        return TickSubscription(asyncio.create_task(once()), list(instrument_keys))

    async def get_open_positions(self) -> list[Position]:
        return []  # nothing to sync without a broker; manual CSV import comes later

    async def get_tradebook(self) -> list[Trade]:
        return []


def main() -> None:  # pragma: no cover - thin CLI
    ap = argparse.ArgumentParser(description="Download one day's NSE F&O bhavcopy")
    ap.add_argument("--date", type=date.fromisoformat, default=cal.now_ist().date())
    ap.add_argument("--dir", default=get_settings().bhavcopy_dir)
    args = ap.parse_args()
    store = BhavcopyStore(args.dir)
    path = store.save(args.date, asyncio.run(download(args.date)))
    print(f"saved {path} ({len(parse_udiff(path.read_text()))} F&O rows)")


if __name__ == "__main__":  # pragma: no cover
    main()
