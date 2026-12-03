"""Minimal protobuf wire-format decoder for the Upstox V3 market data feed.

Upstox V3 ticks are protobuf (`MarketDataFeedV3.proto`). Pulling in protoc-generated code for
the handful of fields we read is overkill, so this decodes the wire format directly and maps
field numbers from that proto. Only what the normalized `Tick` needs is read: LTP, last trade
time, previous close, volume and OI.

Field numbers (MarketDataFeedV3.proto; re-check them if Upstox publishes a new version):
  FeedResponse { type=1; map<string, Feed> feeds=2; int64 currentTs=3 }
  Feed { LTPC ltpc=1 | FullFeed fullFeed=2 | FirstLevelWithGreeks firstLevelWithGreeks=3 }
  FullFeed { MarketFullFeed marketFF=1 | IndexFullFeed indexFF=2 }
  MarketFullFeed { LTPC ltpc=1; ...; int64 vtt=6; double oi=7 }
  IndexFullFeed { LTPC ltpc=1 }
  FirstLevelWithGreeks { LTPC ltpc=1; ...; int64 vtt=4; double oi=5 }
  LTPC { double ltp=1; int64 ltt=2; int64 ltq=3; double cp=4 }
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

VARINT, I64, LEN, I32 = 0, 1, 2, 5


def _varint(buf: bytes, i: int) -> tuple[int, int]:
    shift = result = 0
    while True:
        if i >= len(buf):
            raise ValueError("truncated varint")
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, i
        shift += 7
        if shift > 63:
            raise ValueError("varint too long")


def fields(buf: bytes) -> dict[int, list[tuple[int, object]]]:
    """field number -> [(wire type, raw value)] (ints for VARINT, bytes for LEN/I64/I32)."""
    out: dict[int, list[tuple[int, object]]] = {}
    i = 0
    while i < len(buf):
        key, i = _varint(buf, i)
        num, wt = key >> 3, key & 7
        if wt == VARINT:
            val, i = _varint(buf, i)
        elif wt == I64:
            val, i = buf[i:i + 8], i + 8
        elif wt == LEN:
            n, i = _varint(buf, i)
            val, i = buf[i:i + n], i + n
        elif wt == I32:
            val, i = buf[i:i + 4], i + 4
        else:
            raise ValueError(f"unsupported wire type {wt}")
        out.setdefault(num, []).append((wt, val))
    return out


def _double(f: dict, num: int) -> float | None:
    for wt, v in f.get(num, []):
        if wt == I64:
            return struct.unpack("<d", v)[0]
    return None


def _int(f: dict, num: int) -> int | None:
    for wt, v in f.get(num, []):
        if wt == VARINT:
            return v - (1 << 64) if v >= 1 << 63 else v
    return None


def _msg(f: dict, num: int) -> dict | None:
    for wt, v in f.get(num, []):
        if wt == LEN:
            return fields(v)
    return None


@dataclass
class FeedTick:
    key: str
    ltp: float
    ltt_ms: int | None
    close: float | None
    volume: int | None
    oi: float | None


def decode_feed_response(buf: bytes) -> tuple[list[FeedTick], int | None]:
    """Returns (ticks, server timestamp in ms)."""
    top = fields(buf)
    ticks: list[FeedTick] = []
    for wt, entry in top.get(2, []):  # map entries: {1: key, 2: Feed}
        if wt != LEN:
            continue
        e = fields(entry)
        key_raw = next((v for t, v in e.get(1, []) if t == LEN), None)
        feed = _msg(e, 2)
        if key_raw is None or feed is None:
            continue
        ltpc, vtt, oi = None, None, None
        if (m := _msg(feed, 1)) is not None:
            ltpc = m
        elif (full := _msg(feed, 2)) is not None:
            if (mff := _msg(full, 1)) is not None:
                ltpc, vtt, oi = _msg(mff, 1), _int(mff, 6), _double(mff, 7)
            elif (iff := _msg(full, 2)) is not None:
                ltpc = _msg(iff, 1)
        elif (flg := _msg(feed, 3)) is not None:
            ltpc, vtt, oi = _msg(flg, 1), _int(flg, 4), _double(flg, 5)
        if ltpc is None or (ltp := _double(ltpc, 1)) is None:
            continue
        ticks.append(FeedTick(key=bytes(key_raw).decode(), ltp=ltp, ltt_ms=_int(ltpc, 2),
                              close=_double(ltpc, 4), volume=vtt, oi=oi))
    return ticks, _int(top, 3)


# --------------------------------------------------------------------------- encoder (tests)

def _enc_varint(n: int) -> bytes:
    n &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def enc_field(num: int, value: float | bytes) -> bytes:
    """Encode one field: int -> varint, float -> double, bytes -> length-delimited."""
    if isinstance(value, (bool, int)):
        return _enc_varint(num << 3 | VARINT) + _enc_varint(int(value))
    if isinstance(value, float):
        return _enc_varint(num << 3 | I64) + struct.pack("<d", value)
    return _enc_varint(num << 3 | LEN) + _enc_varint(len(value)) + value
