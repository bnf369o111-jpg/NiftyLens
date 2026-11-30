"""Static contract specifications for supported F&O underlyings.

Lot sizes, strike steps and reference prices are best-effort values as of late 2026.
NSE/BSE revise lot sizes periodically (usually Jan/Jul), so a live provider should
override these from the exchange contract master. Values marked GUESS should be
verified before going live.
"""

from dataclasses import dataclass
from enum import StrEnum


class Exchange(StrEnum):
    NSE = "NSE"
    BSE = "BSE"


class Kind(StrEnum):
    INDEX = "INDEX"
    STOCK = "STOCK"


@dataclass(frozen=True)
class Instrument:
    symbol: str
    name: str
    exchange: Exchange
    kind: Kind
    lot_size: int
    strike_step: float
    has_weekly: bool
    # Mock-engine seeds: reference price (previous close) and annualised vol
    ref_price: float
    base_vol: float
    dividend_yield: float = 0.0
    # How many strikes either side of the reference price the chain lists
    strikes_each_side: int = 40


# Index lot sizes follow the NSE revision effective from the Jan-2026 series
# (NIFTY 65, BANKNIFTY 30, FINNIFTY 60, MIDCPNIFTY 120) and BSE SENSEX 20.
# Weekly expiries: since SEBI's 2024-25 rationalisation each exchange keeps one
# weekly index contract: NIFTY on NSE and SENSEX on BSE. The rest are monthly only.
INDICES: list[Instrument] = [
    Instrument("NIFTY", "NIFTY 50", Exchange.NSE, Kind.INDEX, 65, 50, True,
               ref_price=26150.0, base_vol=0.12, dividend_yield=0.012, strikes_each_side=60),
    Instrument("BANKNIFTY", "NIFTY BANK", Exchange.NSE, Kind.INDEX, 30, 100, False,
               ref_price=59400.0, base_vol=0.135, dividend_yield=0.008, strikes_each_side=60),
    Instrument("FINNIFTY", "NIFTY FIN SERVICE", Exchange.NSE, Kind.INDEX, 60, 50, False,
               ref_price=27650.0, base_vol=0.13, dividend_yield=0.008, strikes_each_side=50),
    Instrument("MIDCPNIFTY", "NIFTY MID SELECT", Exchange.NSE, Kind.INDEX, 120, 25, False,
               ref_price=13850.0, base_vol=0.155, dividend_yield=0.006, strikes_each_side=50),
    Instrument("SENSEX", "S&P BSE SENSEX", Exchange.BSE, Kind.INDEX, 20, 100, True,
               ref_price=85600.0, base_vol=0.12, dividend_yield=0.012, strikes_each_side=60),
]

def _stock(symbol: str, name: str, lot: int, step: float, _weekly: bool, price: float,
           vol: float) -> Instrument:
    return Instrument(symbol, name, Exchange.NSE, Kind.STOCK, lot, step, False,
                      ref_price=price, base_vol=vol, strikes_each_side=25)


# Top NSE F&O stocks. Lot sizes / strike steps / prices are GUESSES (approximate,
# late-2026) and must be refreshed from the NSE contract master for live use.
STOCKS: list[Instrument] = [
    _stock("RELIANCE", "Reliance Industries", 500, 10, False, 1550.0, 0.22),
    _stock("HDFCBANK", "HDFC Bank", 550, 10, False, 1005.0, 0.19),
    _stock("ICICIBANK", "ICICI Bank", 700, 10, False, 1385.0, 0.21),
    _stock("INFY", "Infosys", 400, 20, False, 1610.0, 0.24),
    _stock("TCS", "Tata Consultancy Services", 175, 20, False, 3150.0, 0.22),
    _stock("SBIN", "State Bank of India", 750, 5, False, 955.0, 0.24),
    _stock("AXISBANK", "Axis Bank", 625, 10, False, 1255.0, 0.24),
    _stock("KOTAKBANK", "Kotak Mahindra Bank", 400, 20, False, 2150.0, 0.21),
    _stock("LT", "Larsen & Toubro", 175, 20, False, 4020.0, 0.22),
    _stock("ITC", "ITC", 1600, 2.5, False, 412.0, 0.18),
    _stock("BHARTIARTL", "Bharti Airtel", 475, 20, False, 2110.0, 0.2),
    _stock("HINDUNILVR", "Hindustan Unilever", 300, 20, False, 2460.0, 0.19),
    _stock("BAJFINANCE", "Bajaj Finance", 750, 10, False, 1010.0, 0.28),
    _stock("MARUTI", "Maruti Suzuki", 50, 100, False, 16050.0, 0.23),
    _stock("SUNPHARMA", "Sun Pharmaceutical", 350, 20, False, 1805.0, 0.21),
    _stock("TATASTEEL", "Tata Steel", 5500, 2, False, 171.0, 0.3),
]

INSTRUMENTS: dict[str, Instrument] = {i.symbol: i for i in INDICES + STOCKS}


def get_instrument(symbol: str) -> Instrument | None:
    return INSTRUMENTS.get(symbol.upper())
