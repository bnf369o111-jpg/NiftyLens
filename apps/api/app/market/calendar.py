"""Indian market calendar: IST trading hours, holidays and F&O expiry rules.

Expiry rules (SEBI rationalisation effective 1-Sep-2025):
  * NSE contracts expire on Tuesday, BSE contracts on Thursday.
  * Weekly expiries exist only for one index per exchange (NIFTY, SENSEX).
  * Monthly expiry = last Tuesday (NSE) / last Thursday (BSE) of the month.
  * If the expiry day is a trading holiday, expiry moves to the previous trading day.
"""

from datetime import date, datetime, time, timedelta
from enum import StrEnum
from zoneinfo import ZoneInfo

from app.market.instruments import Exchange, Instrument

IST = ZoneInfo("Asia/Kolkata")
MARKET_OPEN = time(9, 15)
MARKET_CLOSE = time(15, 30)
PRE_OPEN = time(9, 0)

# Trading holidays (weekday closures only). GUESS: the 2026 list is reproduced from
# memory of the NSE circular and must be verified; 2027 is not yet published.
HOLIDAYS: set[date] = {
    date(2026, 1, 26),   # Republic Day
    date(2026, 3, 3),    # Holi
    date(2026, 3, 26),   # Shri Ram Navami
    date(2026, 3, 31),   # Shri Mahavir Jayanti
    date(2026, 4, 3),    # Good Friday
    date(2026, 4, 14),   # Dr. Baba Saheb Ambedkar Jayanti
    date(2026, 5, 1),    # Maharashtra Day
    date(2026, 5, 28),   # Bakri Id
    date(2026, 6, 26),   # Muharram
    date(2026, 9, 14),   # Ganesh Chaturthi
    date(2026, 10, 2),   # Mahatma Gandhi Jayanti
    date(2026, 10, 20),  # Dussehra
    date(2026, 11, 10),  # Diwali Balipratipada
    date(2026, 11, 24),  # Guru Nanak Jayanti
    date(2026, 12, 25),  # Christmas
    date(2027, 1, 26),   # Republic Day
}

EXPIRY_WEEKDAY = {Exchange.NSE: 1, Exchange.BSE: 3}  # Mon=0 -> Tue=1, Thu=3


class MarketStatus(StrEnum):
    PRE_OPEN = "PRE_OPEN"
    OPEN = "OPEN"
    CLOSED = "CLOSED"


def now_ist() -> datetime:
    return datetime.now(IST)


def is_trading_day(d: date) -> bool:
    return d.weekday() < 5 and d not in HOLIDAYS


def market_status(at: datetime | None = None) -> MarketStatus:
    at = (at or now_ist()).astimezone(IST)
    if not is_trading_day(at.date()):
        return MarketStatus.CLOSED
    t = at.time()
    if PRE_OPEN <= t < MARKET_OPEN:
        return MarketStatus.PRE_OPEN
    if MARKET_OPEN <= t < MARKET_CLOSE:
        return MarketStatus.OPEN
    return MarketStatus.CLOSED


def previous_trading_day(d: date) -> date:
    d -= timedelta(days=1)
    while not is_trading_day(d):
        d -= timedelta(days=1)
    return d


def _adjust_for_holiday(d: date) -> date:
    return d if is_trading_day(d) else previous_trading_day(d)


def _last_weekday_of_month(year: int, month: int, weekday: int) -> date:
    nxt = date(year + (month == 12), month % 12 + 1, 1)
    d = nxt - timedelta(days=1)
    while d.weekday() != weekday:
        d -= timedelta(days=1)
    return d


def monthly_expiries(exchange: Exchange, start: date, count: int = 3) -> list[date]:
    wd = EXPIRY_WEEKDAY[exchange]
    out: list[date] = []
    y, m = start.year, start.month
    while len(out) < count:
        exp = _adjust_for_holiday(_last_weekday_of_month(y, m, wd))
        if exp >= start:
            out.append(exp)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def weekly_expiries(exchange: Exchange, start: date, count: int = 4) -> list[date]:
    wd = EXPIRY_WEEKDAY[exchange]
    d = start + timedelta(days=(wd - start.weekday()) % 7)
    out: list[date] = []
    while len(out) < count:
        exp = _adjust_for_holiday(d)
        if exp >= start:
            out.append(exp)
        d += timedelta(days=7)
    return out


def expiries_for(inst: Instrument, at: datetime | None = None) -> list[date]:
    """Listed expiries, nearest first. An expiry stays listed until 15:30 IST on its day."""
    at = (at or now_ist()).astimezone(IST)
    start = at.date()
    if at.time() >= MARKET_CLOSE:
        start += timedelta(days=1)
    exps = set(monthly_expiries(inst.exchange, start, 3))
    if inst.has_weekly:
        exps.update(weekly_expiries(inst.exchange, start, 4))
    return sorted(exps)


def expiry_datetime(expiry: date) -> datetime:
    return datetime.combine(expiry, MARKET_CLOSE, tzinfo=IST)


def year_fraction(expiry: date, at: datetime | None = None) -> float:
    """Calendar time to 15:30 IST on expiry, ACT/365, floored at ~1 minute."""
    at = (at or now_ist()).astimezone(IST)
    secs = (expiry_datetime(expiry) - at).total_seconds()
    return max(secs, 60.0) / (365.0 * 24 * 3600)
