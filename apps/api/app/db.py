"""SQLAlchemy access to the shared PostgreSQL database.

Prisma (apps/web/prisma) owns the schema and migrations. FastAPI only reads/writes
rows, so tables are reflected rather than redeclared here.
"""

from functools import lru_cache

from sqlalchemy import Engine, MetaData, create_engine, text

from app.config import get_settings

TABLES = (
    "users",
    "oauth_accounts",
    "subscriptions",
    "payments",
    "saved_portfolios",
    "portfolio_legs",
)


@lru_cache
def get_engine() -> Engine:
    return create_engine(get_settings().sqlalchemy_url, pool_pre_ping=True, pool_size=5)


@lru_cache
def get_metadata() -> MetaData:
    md = MetaData()
    md.reflect(bind=get_engine(), only=list(TABLES))
    return md


def ping() -> bool:
    try:
        with get_engine().connect() as conn:
            conn.execute(text("select 1"))
        return True
    except Exception:  # noqa: BLE001 - health check must not raise
        return False
