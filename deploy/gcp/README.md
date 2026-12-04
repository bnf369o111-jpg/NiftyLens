# Deploying NiftyLens to Google Cloud

`deploy.sh` sets everything up and deploys the current code in one go. It is safe to re-run:
the first run creates the resources, and later runs just build and deploy the new code.

| Resource | What it is |
| --- | --- |
| Cloud Run `niftylens-web` | Next.js app, public URL |
| Cloud Run `niftylens-api` | FastAPI and the mock market data feed |
| Cloud SQL `niftylens-db` | PostgreSQL 16, smallest tier (`db-f1-micro`) |
| Secret Manager | `AUTH_SECRET` (generated), `DATABASE_URL` (holds the generated DB password), and any `*_SECRET` / `*_PASSWORD` from `web.env` |
| Artifact Registry `niftylens` | Docker images, built by Cloud Build (no Docker needed on your machine) |
| Service accounts | `niftylens-run` (runtime) and `niftylens-build` (image builds) |

Everything is in `asia-south1` (Mumbai). The browser only talks to the web service; it proxies
`/api/market/*`, including the live-chain WebSocket, to the API. Database migrations run each
time the web service starts. Market data and checkout run in mock mode, so no keys are needed.

## Run it

1. Open <https://console.cloud.google.com>, create a project (or pick one), and make sure
   **billing is linked** to it (Billing > Link a billing account). Cloud SQL needs billing,
   even within the free trial credit.
2. Click the **Activate Cloud Shell** button (top right, `>_`). It already has `gcloud`
   signed in as you.
3. In Cloud Shell:

   ```bash
   git clone https://github.com/bnf369o111-jpg/NiftyLens.git
   cd NiftyLens
   gcloud config set project YOUR_PROJECT_ID
   ./deploy/gcp/deploy.sh
   ```

   The first run takes 15 to 20 minutes, mostly creating the database. When it finishes it
   prints the app URL, which looks like
   `https://niftylens-web-<project number>.asia-south1.run.app`.

To deploy new code later: `cd NiftyLens && git pull && ./deploy/gcp/deploy.sh`.

To see what it would do without changing anything: `DRY_RUN=1 ./deploy/gcp/deploy.sh`.

Settings you can override with environment variables: `PROJECT_ID`, `REGION`, `DB_TIER`,
`DB_INSTANCE`, `BUILD_REGION` (default `global`), `API_SERVICE`, `WEB_SERVICE`, `WEB_ENV_FILE`.

## Optional: login providers, email, Razorpay

```bash
cp deploy/gcp/web.env.example deploy/gcp/web.env
nano deploy/gcp/web.env        # fill in what you need, leave the rest blank
./deploy/gcp/deploy.sh
```

`web.env` is git-ignored. Keys ending in `_SECRET` or `_PASSWORD` are stored in Secret Manager.
The script prints the Google/GitHub OAuth callback URLs and the Razorpay webhook URL to register.
Until SMTP is set, verification and password-reset links are printed in the web logs:

```bash
gcloud run services logs read niftylens-web --region asia-south1
```

## Your own domain

Cloud Run's simple domain mapping isn't offered in `asia-south1`, so `domain.sh` puts Google's
global HTTPS load balancer in front of the web service. You get a free managed SSL certificate,
`www` redirected to the bare domain and `http` redirected to `https`. The live-chain WebSocket and
login cookies pass straight through. It costs about $18 a month.

```bash
./deploy/gcp/domain.sh nifty-lens.com
```

It prints an IP address. At your domain registrar, add two **A** records: `@` and `www`, both pointing
to that IP. Remove any other A, AAAA or CNAME records for `@` and `www`. The certificate becomes
ACTIVE 15 to 60 minutes after DNS updates, sometimes a few hours, and then `https://nifty-lens.com`
works. `deploy.sh` detects the domain on later runs and keeps `AUTH_URL`/`APP_URL` pointing at it.

## Cost

Roughly, at low traffic:

- Cloud SQL `db-f1-micro`: about $9 to $10 a month. It runs all the time and is the main cost.
- Cloud Run: scales to zero when idle, so usually within the free tier. The first visit after
  an idle spell takes a few seconds while an instance starts.
- Cloud Build, Artifact Registry, Secret Manager: usually cents.

New Google Cloud accounts get trial credit that covers this for a while.

## Remove everything

```bash
gcloud run services delete niftylens-web niftylens-api --region asia-south1
gcloud sql instances delete niftylens-db          # deletes all data
gcloud secrets list --filter='name~niftylens' --format='value(name)' | xargs -n1 gcloud secrets delete --quiet
gcloud artifacts repositories delete niftylens --location asia-south1
# only if you ran domain.sh:
gcloud compute forwarding-rules delete niftylens-https niftylens-http --global
gcloud compute target-https-proxies delete niftylens-https-proxy --global
gcloud compute target-http-proxies delete niftylens-http-proxy --global
gcloud compute url-maps delete niftylens-urlmap niftylens-http-redirect --global
gcloud compute ssl-certificates delete niftylens-cert --global
gcloud compute backend-services delete niftylens-web-backend --global
gcloud compute network-endpoint-groups delete niftylens-web-neg --region asia-south1
gcloud compute addresses delete niftylens-ip --global
```

## Notes

- The API runs as at most one instance so every user sees the same mock market feed. Raise
  `--max-instances` in `deploy.sh` once a live market data provider is plugged in.
- `API_INTERNAL_URL` is baked into the web image at build time (Next.js rewrites), so the script
  builds the web image after it knows the API's URL.
