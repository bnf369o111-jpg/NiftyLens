"""Builds the MarketDataProvider chosen by MARKET_DATA_PROVIDER."""

from app.config import Settings
from app.market.provider import MarketDataProvider

LIVE_PROVIDERS = {"dhan", "kite", "upstox", "truedata"}


def build_provider(settings: Settings) -> MarketDataProvider:
    name = settings.market_data_provider.lower().strip()
    if name == "mock":
        from app.market.mock import MockMarketDataProvider

        return MockMarketDataProvider(settings)
    if name in LIVE_PROVIDERS:
        # Each live adapter will live in app/market/<name>.py and subclass
        # MarketDataProvider; none is implemented yet.
        raise NotImplementedError(
            f"MARKET_DATA_PROVIDER={name!r} is not implemented yet; use 'mock'."
        )
    raise ValueError(f"Unknown MARKET_DATA_PROVIDER={name!r}")
