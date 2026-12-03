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

**Deploying:** see [DEPLOY.md](DEPLOY.md) (one-click Render Blueprint, `render.yaml`) or
[deploy/gcp/README.md](deploy/gcp/README.md) (Google Cloud script).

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

## Auth, plans and billing (Step 2)

- **Auth.js v5** (`apps/web/src/auth.ts`): email + password (bcrypt, cost 12) with email verification and
  password reset, plus Google / GitHub / Apple / X when their `AUTH_<PROVIDER>_ID/SECRET` are set.
  Without `SMTP_HOST`, verification and reset emails are printed to the web server console.
- **Shared session**: the Auth.js cookie is an HS256 JWT signed with `AUTH_SECRET`, carrying
  `sub`, `email`, `tier` (`FREE | PRO_MONTHLY | PRO_ANNUAL | ADMIN`) and `tierExp`. FastAPI verifies it
  from the forwarded cookie or `Authorization: Bearer` (`apps/api/app/core/security.py`).
  **`AUTH_SECRET` must be the same in both apps.**
- **Plans** live in `apps/web/src/lib/plans.ts` (mirrored in `apps/api/app/core/entitlements.py`).
- **Billing**: `PAYMENTS_MODE=mock` (default) gives a working checkout with no keys; `razorpay` uses
  Razorpay Subscriptions (UPI Autopay + cards). Webhook URL: `<APP_URL>/api/billing/webhook`.
  In mock mode, /account has buttons to fire `subscription.charged / pending / halted / cancelled`.
- **Gating**: `<ProGate feature=…>` blurs and locks UI; the API returns `403 {code: "PRO_REQUIRED"}`.
  Free users get the chain capped to ATM ± 5 with Greeks hidden; `/pcr-history` is Pro-only.
- To make someone admin: `UPDATE users SET tier = 'ADMIN' WHERE email = '…';`

## Quant engine (Step 3)

All in `apps/api/app/quant`, vectorised with numpy/scipy:

- **`bsm.py`**: Black-Scholes-Merton with continuous dividend yield `q` (all NSE/BSE options are
  European). Greeks: delta, gamma, theta (₹ per calendar day), vega and rho (₹ per 1 point).
  Expired or zero-vol inputs fall back to the sigma -> 0 limit instead of returning NaN.
- **`iv.py`**: implied vol from LTP. Newton-Raphson from a Manaster-Koehler / Brenner-Subrahmanyam
  start, solved on the OTM side via put-call parity, with a Brent fallback. Premiums outside
  no-arbitrage bounds return no IV.
- **`payoff.py`**: multi-leg analytics in ₹ for the whole position: expiry curve, target-date (T+0)
  curve, max profit / loss (exact for one expiry; flagged approximate for calendars), breakevens,
  reward:risk, Probability of Profit (risk-neutral lognormal at the nearest expiry, using ATM IV),
  and net Greeks.
- **`strategies.py`**: templates (straddle, strangle, iron condor, iron butterfly, bull call /
  bear put spreads, 1x2 ratio spreads, calendars) placed on the live strike ladder.

Risk-free rate defaults to 10% (`RISK_FREE_RATE=0.10`); requests may override it.

| Method | Path | |
|---|---|---|
| POST | `/api/v1/quant/bsm` | batch premium + Greeks |
| POST | `/api/v1/quant/iv` | batch IV from premiums |
| GET | `/api/v1/strategy/templates` | available templates |
| POST | `/api/v1/strategy/template` | template -> legs at live strikes and LTPs |
| POST | `/api/v1/strategy/analyze` | payoff curves, metrics, net and leg Greeks, What-If |

Wire units follow the chain: IV, rates and yields in percent, premiums ₹ per unit, P&L and Greeks
in ₹ for the position. Unlimited profit/loss is `null` with `max_*_unlimited: true`.
Free plan: `analyze` accepts up to 2 legs and no `what_if`; otherwise `403 PRO_REQUIRED`
(`unlimitedLegs` / `whatIfSliders`).

Tests: `cd apps/api && uv run pytest` (textbook reference values from Hull and Haug,
put-call parity, finite-difference Greeks, IV round trips, closed-form strategy results, POP vs
Monte Carlo).

## Option Chain and Strategy Builder (Step 4)

- **`/chain`** (`apps/web/src/components/chain/`): calls left, strikes centre, puts right with OI (bar scaled
  to the side's max), Chg OI, Volume, IV, Delta, Theta, Vega, LTP and Chg %. ITM cells are shaded, the ATM
  row is tinted, a spot marker sits between the strikes around spot and the max-pain strike is underlined.
  Top bar: spot, futures (with basis), India VIX, PCR, max pain, ATM IV, lot size and DTE.
  Prices stream over the API WebSocket (`useChainStream`), which the Next.js rewrite proxies; it falls back
  to HTTP polling and keeps retrying the socket. Set `NEXT_PUBLIC_API_WS_URL` if the API is on another host.
  Hover an LTP for **B / S** to send that contract to the Strategy Builder (tap targets are always visible on touch).
- **`/strategy`** (`apps/web/src/components/strategy/`): templates, leg editor (B/S, expiry, strike, CE/PE,
  lots, entry price; changing the contract re-prices the entry at its LTP), payoff chart (Recharts) with the
  expiry curve split green/red at zero, the T+0 or target-date curve, breakeven markers, spot / target lines,
  a ±1σ band and a hover tooltip; metrics (max profit / loss, reward:risk, POP, net debit/credit, breakevens,
  P&L at target) and net Greeks. All numbers come from `POST /strategy/analyze`, re-run on every edit and
  every 2 s so P&L follows the market. Legs live in a Zustand store persisted to `localStorage`.
- **Gating**: Free shows ATM ± 5 strikes with Greeks locked, at most 2 legs (4-leg templates and a 3rd leg open
  the Upgrade modal) and a blurred What-If panel. The API enforces the same limits.


## Read-only BYOK broker layer

Users bring their own broker API keys for free live data. **Strictly read-only:** there is no
order placement, modification or cancellation anywhere, by design.

- **Interface:** `BrokerReadAdapter` (`apps/api/app/brokers/base.py`, TypeScript mirror in
  `apps/web/src/lib/brokers/types.ts`): `connect`, `get_option_chain`, `subscribe_ticks`,
  `get_open_positions`, `get_tradebook` (+ optional `estimate_margin`). Every adapter returns the
  same normalized models; chains reuse `OptionChain`, with IV solved from LTP and Greeks from the
  shared BSM engine.
- **Adapters:** `upstox.py` (OAuth token exchange, REST chain/positions/trades, Market Data Feed
  V3 protobuf WebSocket), `angelone.py` (TOTP login, scrip master + batched quotes, positions,
  tradebook, margin calculator, SmartStream 2.0 binary WebSocket), `bhavcopy.py` (no broker:
  NSE F&O UDiFF bhavcopy with editable BSM inputs, or the simulator if none is ingested).
  ICICI Breeze is listed as "coming soon".
- **Read-only enforcement:** adapters can only call `(method, path)` pairs on an explicit
  allowlist (`ReadOnlyHttp`); tests fail if an order-like method, path or route appears.
- **Credentials:** keys are encrypted in the browser (Web Crypto AES-256-GCM, non-extractable
  key in IndexedDB, `lib/brokers/vault.ts`). The API uses them once for login and keeps only the
  daily token, in memory, until 23:59 IST (`sessions.py`). MPIN/TOTP are never stored; logs are
  scrubbed; validation errors never echo inputs. Several API workers need sticky sessions (or a
  Redis store) because sessions are per process.
- **UI:** Broker Hub modal (header "Connect broker" button, `components/brokers/BrokerHubModal.tsx`)
  and the Upstox redirect page `/brokers/upstox/callback`.
- **EOD data:** `uv run python -m app.brokers.bhavcopy --date 2026-12-01` caches one day's file in
  `BHAVCOPY_DIR`.

| Method | Path | |
|---|---|---|
| GET | `/api/v1/brokers` | supported brokers and the fields each needs |
| GET | `/api/v1/brokers/session` | current session (or FALLBACK: EOD / simulated) |
| POST | `/api/v1/brokers/connect` | start a read-only session (signed-in users) |
| DELETE | `/api/v1/brokers/session` | disconnect |
| GET | `/api/v1/brokers/chain/{symbol}` | normalized chain; EOD mode takes `r`, `q`, `iv`, `spot` |
| GET | `/api/v1/brokers/positions`, `/tradebook` | read-only portfolio sync |
| WS | `/api/v1/ws/brokers/ticks?keys=` | unified live LTP stream |
| POST | `/api/v1/strategy/heatmap` | Pro: BSM P&L heatmap (spot ±x% × DTE), IV shift, Trade Repair |

New tables (`20261202120000_byok_strategies_paper_eod`): `saved_strategies`,
`paper_accounts` (₹5,00,000 virtual capital), `paper_positions`, `paper_trades`,
`eod_bhavcopy_files`, `eod_option_quotes`, `eod_underlying_metrics`. No table holds broker keys
or tokens.
