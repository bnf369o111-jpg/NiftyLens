from datetime import date, datetime

from app.market import calendar as cal
from app.market.instruments import INSTRUMENTS


def at(y, m, d, hh=10, mm=0):
    return datetime(y, m, d, hh, mm, tzinfo=cal.IST)


def test_nse_monthly_is_last_tuesday():
    assert cal.monthly_expiries(INSTRUMENTS["BANKNIFTY"].exchange, date(2026, 12, 1), 1) == [
        date(2026, 12, 29)
    ]


def test_bse_monthly_is_last_thursday():
    assert cal.monthly_expiries(INSTRUMENTS["SENSEX"].exchange, date(2026, 12, 1), 1) == [
        date(2026, 12, 31)
    ]


def test_holiday_moves_expiry_to_previous_trading_day():
    # Last Tuesday of Jan 2027 is 26-Jan (Republic Day) -> Monday 25-Jan.
    exps = cal.monthly_expiries(INSTRUMENTS["NIFTY"].exchange, date(2027, 1, 1), 1)
    assert exps == [date(2027, 1, 25)]
    # Weekly on Tue 24-Nov-2026 (Guru Nanak Jayanti) -> Mon 23-Nov.
    assert date(2026, 11, 23) in cal.expiries_for(INSTRUMENTS["NIFTY"], at(2026, 11, 20))


def test_weekly_only_for_nifty_and_sensex():
    now = at(2026, 12, 1)
    assert len(cal.expiries_for(INSTRUMENTS["NIFTY"], now)) > 3
    assert len(cal.expiries_for(INSTRUMENTS["SENSEX"], now)) > 3
    for sym in ("BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "RELIANCE"):
        assert len(cal.expiries_for(INSTRUMENTS[sym], now)) == 3


def test_expiry_day_listed_until_close():
    nifty = INSTRUMENTS["NIFTY"]
    assert cal.expiries_for(nifty, at(2026, 12, 1, 15, 29))[0] == date(2026, 12, 1)
    assert cal.expiries_for(nifty, at(2026, 12, 1, 15, 30))[0] == date(2026, 12, 8)


def test_market_status_ist_hours():
    assert cal.market_status(at(2026, 11, 30, 9, 14)) == cal.MarketStatus.PRE_OPEN
    assert cal.market_status(at(2026, 11, 30, 9, 15)) == cal.MarketStatus.OPEN
    assert cal.market_status(at(2026, 11, 30, 15, 29)) == cal.MarketStatus.OPEN
    assert cal.market_status(at(2026, 11, 30, 15, 30)) == cal.MarketStatus.CLOSED
    assert cal.market_status(at(2026, 11, 28, 11, 0)) == cal.MarketStatus.CLOSED  # Saturday
    assert cal.market_status(at(2026, 12, 25, 11, 0)) == cal.MarketStatus.CLOSED  # holiday


def test_index_lot_sizes():
    lots = {s: INSTRUMENTS[s].lot_size for s in ("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX")}
    assert lots == {"NIFTY": 65, "BANKNIFTY": 30, "FINNIFTY": 60, "MIDCPNIFTY": 120, "SENSEX": 20}
