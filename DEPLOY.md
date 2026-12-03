# Deploying NiftyLens to Render

`render.yaml` is a [Render Blueprint](https://render.com/docs/infrastructure-as-code). One click
creates three things in Render's Singapore region (closest to India):

| Resource        | What it is                         | Plan in the file | Public URL                               |
| --------------- | ---------------------------------- | ---------------- | ---------------------------------------- |
| `niftylens-web` | Next.js app (Docker)               | free             | `https://niftylens-web.onrender.com`     |
| `niftylens-api` | FastAPI + mock market data (Docker) | free             | `https://niftylens-api.onrender.com`     |
| `niftylens-db`  | PostgreSQL 16                      | free             | internal only                            |

The browser only ever talks to the web service. Next.js proxies `/api/market/*` (HTTP and the
live-chain WebSocket) to the API, so the session cookie stays first-party.

Database migrations run automatically every time the web service starts
(`prisma migrate deploy`). `AUTH_SECRET` is generated once by Render and shared by both
services through the `niftylens-shared` environment group.

Out of the box the deployed app uses **mock market data** and **mock checkout**, so it needs no
API keys. Email sign-up works, but without SMTP the verification email is only printed in the
web service's logs (see step 5).

## 1. One-time setup (you)

1. Sign in at <https://dashboard.render.com> (GitHub sign-in is easiest). No card is needed for
   the free plans.
2. **New > Blueprint**, connect GitHub when asked, and pick the `NiftyLens` repository.
   Render reads `render.yaml` from the default branch, so the deploy branch must be merged
   first (or pick the branch on the Blueprint page).
3. Render lists the three resources and asks for the values marked `sync: false`
   (OAuth, SMTP, Razorpay). **Leave them all blank for a first deploy** and click **Apply**.
4. Wait for both services to go green (the first Docker build takes 5 to 10 minutes).

## 2. Check the URLs Render assigned

Open each service in the dashboard and look at the URL under its name.

- If they are exactly `https://niftylens-web.onrender.com` and
  `https://niftylens-api.onrender.com`, you are done. Open the web URL.
- If Render added a suffix (the name was taken), update these and redeploy:
  - `niftylens-web` > Environment: `API_INTERNAL_URL` = the API's URL, `AUTH_URL` and
    `APP_URL` = the web URL. Then **Manual Deploy > Clear build cache & deploy**
    (`API_INTERNAL_URL` is baked in at build time).
  - `niftylens-api` > Environment: `API_CORS_ORIGINS` = the web URL.
  - Also change the same values in `render.yaml` so the Blueprint stays in sync.

## 3. Optional: Google / GitHub login

Create OAuth apps and register these callback URLs (use your real web URL):

- Google (<https://console.cloud.google.com/apis/credentials>, OAuth client ID, type Web):
  `https://niftylens-web.onrender.com/api/auth/callback/google`
- GitHub (<https://github.com/settings/developers>, New OAuth App):
  `https://niftylens-web.onrender.com/api/auth/callback/github`

Then set `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` and/or `AUTH_GITHUB_ID` / `AUTH_GITHUB_SECRET`
on `niftylens-web`. Each provider's button appears only when both of its values are set.

## 4. Optional: real payments (Razorpay)

Keep `PAYMENTS_MODE=mock` until you have Razorpay keys. To go live:

1. Razorpay dashboard > Subscriptions > Plans: create a monthly ₹99 plan and a yearly ₹499 plan.
2. Settings > Webhooks: URL `https://niftylens-web.onrender.com/api/billing/webhook`, events
   `subscription.activated`, `subscription.charged`, `subscription.halted`,
   `subscription.cancelled`; choose a webhook secret.
3. On `niftylens-web` set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`,
   `RAZORPAY_PLAN_ID_PRO_MONTHLY`, `RAZORPAY_PLAN_ID_PRO_ANNUAL`, then `PAYMENTS_MODE=razorpay`.
4. Optionally set the `SELLER_*` values (legal name, address, GSTIN, state) printed on invoices.

## 5. Optional: email (verification and password reset)

Set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `EMAIL_FROM` on `niftylens-web` (any SMTP
provider: Resend, Brevo, Zoho, Gmail app password). Port 587 with STARTTLS is the default; set
`SMTP_PORT` / `SMTP_SECURE` if yours differs. Until then, find the verification link in
**niftylens-web > Logs**.

## Free plan limits and upgrades

- Free web services sleep after 15 minutes idle; the next visit takes about a minute to wake.
  The API sleeps separately, so the first option chain load after a pause can also be slow.
  Upgrading both services to **Starter** (about $7/month each) keeps them awake.
- The free database is **deleted after 30 days**. Switch `niftylens-db` to **Basic-256mb**
  (about $6/month) before then to keep users and subscriptions.
- A custom domain can be added under each service's **Settings > Custom Domains**. Update
  `AUTH_URL`, `APP_URL`, `API_CORS_ORIGINS` and the OAuth callback URLs to match.

## Google Cloud

See [deploy/gcp/README.md](deploy/gcp/README.md): one script (`deploy/gcp/deploy.sh`) sets up
Cloud Run, Cloud SQL and Secret Manager and deploys from your checkout.

## Other hosts

Both apps are plain Docker images (`apps/web/Dockerfile` with the repo root as context,
`apps/api/Dockerfile` with `apps/api` as context), so any container host works. The web image
needs `API_INTERNAL_URL` at **build** time; both read `PORT` at run time.
