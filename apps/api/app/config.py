from functools import lru_cache
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../../.env", ".env"), extra="ignore")

    database_url: str = "postgresql://niftylens:niftylens@localhost:5432/niftylens"
    api_cors_origins: str = "http://localhost:3000"

    market_data_provider: str = "mock"
    mock_tick_ms: int = 1000
    mock_always_open: bool = True
    mock_seed: int | None = 42
    risk_free_rate: float = 0.10

    # Read-only BYOK broker layer. Where NSE F&O bhavcopy CSVs are cached for fallback mode.
    bhavcopy_dir: str = "data/bhavcopy"

    # Same value as apps/web AUTH_SECRET: verifies the HS256 session JWT.
    auth_secret: str = ""

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.api_cors_origins.split(",") if o.strip()]

    @property
    def sqlalchemy_url(self) -> str:
        # Prisma-style URLs carry ?schema=public which psycopg does not understand; drop it but
        # keep libpq options such as ?host=/cloudsql/<instance> (Cloud SQL unix socket).
        parts = urlsplit(self.database_url)
        query = urlencode([(k, v) for k, v in parse_qsl(parts.query) if k != "schema"])
        scheme = "postgresql+psycopg" if parts.scheme in ("postgresql", "postgres") else parts.scheme
        return urlunsplit((scheme, parts.netloc, parts.path, query, parts.fragment))


@lru_cache
def get_settings() -> Settings:
    return Settings()
