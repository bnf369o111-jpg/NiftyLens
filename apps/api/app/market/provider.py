"""MarketDataProvider: the one interface every data source implements.

Swap sources with MARKET_DATA_PROVIDER in .env. Routers only talk to this interface,
so a live adapter (DhanHQ, Kite, Upstox, TrueData) is a drop-in replacement for the
mock engine.
"""

from abc import ABC, abstractmethod
from datetime import date

from app.market.models import InstrumentOut, OptionChain, PcrPoint, UnderlyingQuote


class MarketDataError(Exception):
    """Raised for unknown symbols/expiries or upstream failures."""


class MarketDataProvider(ABC):
    name: str = "base"

    async def start(self) -> None:
        """Open connections / start background tasks."""

    async def stop(self) -> None:
        """Close connections / stop background tasks."""

    @abstractmethod
    def instruments(self) -> list[InstrumentOut]: ...

    @abstractmethod
    def expiries(self, symbol: str) -> list[date]: ...

    @abstractmethod
    def quote(self, symbol: str) -> UnderlyingQuote: ...

    @abstractmethod
    def vix(self) -> float: ...

    @abstractmethod
    def option_chain(self, symbol: str, expiry: date | None = None,
                     strikes: int | None = None) -> OptionChain:
        """Chain for one expiry (nearest if None).

        strikes: number of strikes on each side of ATM to return (None = all).
        PCR and max pain are always computed over the full chain.
        """

    @abstractmethod
    def pcr_history(self, symbol: str) -> list[PcrPoint]:
        """Intraday PCR vs spot samples for the nearest expiry."""
