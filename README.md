# NiftyLens

Options analytics for Indian markets (NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX and
top NSE F&O stocks): option chain, strategy builder and payoff, OI and volatility analytics,
and paper-trading portfolios. Analysis and simulation only, no order execution.

## Layout

```
apps/
  web/   Next.js (App Router) + TypeScript + Tailwind + Zustand. Prisma owns the DB schema.
  api/   FastAPI + numpy/scipy. Market data adapters, BSM pricing and Greeks.
docker-compose.yml   PostgreSQL 16 + api + web
.env.example         every setting, documented
```

## Quick start

Prerequisites: Node 22 + pnpm 10, Python 3.12+ with [uv](https://docs.astral.sh/uv/), Docker.

```bash
cp .env.example .env && cp .env.example apps/web/.env   # Prisma reads apps/web/.env
pnpm install
pnpm db:up            # start PostgreSQL in Docker
pnpm db:deploy        # apply Prisma migrations
pnpm dev:api          # FastAPI on http://localhost:8000  (docs at /docs)
pnpm dev              # Next.js on http://localhost:3000
```

Or run everything in containers: `docker compose up --build`.

Tests: `pnpm test:api` (pytest), `pnpm typecheck`, `pnpm lint`.

## Database

The schema lives in `apps/web/prisma/schema.prisma`; change it there and run
`pnpm db:migrate`. Tables: `users`, `oauth_accounts`, `sessions`, `verification_tokens`,
`subscriptions`, `payments`, `saved_portfolios`, `portfolio_legs`. Auth models follow the
Auth.js Prisma adapter. FastAPI connects to the same `DATABASE_URL` via SQLAlchemy and
reflects these tables (`apps/api/app/db.py`) rather than redeclaring them.

## Market data

`MARKET_DATA_PROVIDER` selects the data source. Every source implements
`MarketDataProvider` (`apps/api/app/market/provider.py`):
`instruments`, `expiries`, `quote`, `vix`, `option_chain`, `pcr_history`.

`mock` (default) is a live-ticking simulated market (`apps/api/app/market/mock.py`):
correlated GBM spots, a mean-reverting India VIX, a skewed IV surface, BSM prices on the
₹0.05 tick, and OI/volume that build through the day and react to spot moves.
`dhan`, `kite`, `upstox` and `truedata` are reserved names for live adapters to come.

Contract rules (`instruments.py`, `calendar.py`):
* Lot sizes: NIFTY 65, BANKNIFTY 30, FINNIFTY 60, MIDCPNIFTY 120, SENSEX 20.
* Expiries: NSE on Tuesday, BSE on Thursday. Weekly only for NIFTY and SENSEX; monthly
  is the last Tuesday/Thursday; a holiday moves expiry to the previous trading day.
* Market hours 09:15-15:30 IST (pre-open from 09:00). `MOCK_ALWAYS_OPEN=true` keeps the
  mock ticking outside hours for development.

### API

| Method | Path | |
|---|---|---|
| GET | `/health` | provider + DB status |
| GET | `/api/v1/market/status` | OPEN / PRE_OPEN / CLOSED in IST |
| GET | `/api/v1/instruments` | symbols, lot sizes, strike steps |
| GET | `/api/v1/expiries/{symbol}` | listed expiries, nearest first |
| GET | `/api/v1/quote/{symbol}` | spot, OHLC, change, near-month futures |
| GET | `/api/v1/vix` | India VIX |
| GET | `/api/v1/chain/{symbol}?expiry=&strikes=` | option chain with OI, IV, Greeks, PCR, max pain |
| GET | `/api/v1/pcr-history/{symbol}` | intraday PCR vs spot (1-minute samples) |
| WS | `/api/v1/ws/chain/{symbol}?expiry=&strikes=` | chain pushed every tick |

The web app proxies `/api/market/*` to `/api/v1/*`, so the browser uses one origin.
