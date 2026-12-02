"""Which brokers exist, what each needs from the user, and how to build an adapter."""

from __future__ import annotations

from collections.abc import Callable

from app.brokers.angelone import AngelOneReadAdapter
from app.brokers.base import BrokerError, BrokerReadAdapter
from app.brokers.models import BrokerField, BrokerId, BrokerInfo
from app.brokers.upstox import UpstoxReadAdapter

AdapterFactory = Callable[[BrokerId], BrokerReadAdapter]

READ_SCOPES = ["Option chain & quotes", "Live LTP ticks", "Open positions", "Tradebook"]

CATALOG: list[BrokerInfo] = [
    BrokerInfo(
        id=BrokerId.UPSTOX, name="Upstox", available=True, auth="oauth",
        fields=[
            BrokerField(name="api_key", label="API key", secret=False),
            BrokerField(name="api_secret", label="API secret", secret=True,
                        hint="Used once to exchange the login code; never stored on our servers"),
        ],
        feed="Market Data Feed V3 (WebSocket, protobuf)", read_scopes=READ_SCOPES,
        docs_url="https://upstox.com/developer/api-documentation/",
        note="You log in on Upstox's own page; we receive a one-day read token."),
    BrokerInfo(
        id=BrokerId.ANGELONE, name="Angel One", available=True, auth="totp",
        fields=[
            BrokerField(name="api_key", label="SmartAPI key", secret=True),
            BrokerField(name="client_code", label="Client code", secret=False),
            BrokerField(name="pin", label="MPIN", secret=True, hint="Never stored"),
            BrokerField(name="totp", label="TOTP (6 digits)", secret=True,
                        hint="From your authenticator app; asked every day"),
        ],
        feed="SmartStream WebSocket 2.0", read_scopes=[*READ_SCOPES, "Margin calculator"],
        docs_url="https://smartapi.angelbroking.com/docs"),
    BrokerInfo(
        id=BrokerId.BREEZE, name="ICICI Breeze", available=False, auth="oauth", fields=[],
        feed="breeze_connect WebSocket", read_scopes=[*READ_SCOPES, "Historical F&O"],
        docs_url="https://api.icicidirect.com/breezeapi/documents/index.html",
        note="Coming soon"),
]


def default_factory(broker: BrokerId) -> BrokerReadAdapter:
    if broker == BrokerId.UPSTOX:
        return UpstoxReadAdapter()
    if broker == BrokerId.ANGELONE:
        return AngelOneReadAdapter()
    raise BrokerError(f"{broker} is not available yet")
