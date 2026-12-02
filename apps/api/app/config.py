from functools import lru_cache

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
        # Prisma-style URLs carry ?schema=public which psycopg does not understand.
        url = self.database_url.split("?")[0]
        if url.startswith("postgresql://"):
            url = "postgresql+psycopg://" + url[len("postgresql://") :]
        return url


@lru_cache
def get_settings() -> Settings:
    return Settings()
