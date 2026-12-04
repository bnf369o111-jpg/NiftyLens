#!/usr/bin/env bash
# Deploy NiftyLens to Google Cloud:
#   Cloud Run  niftylens-api  (FastAPI + mock market data, from apps/api/Dockerfile)
#   Cloud Run  niftylens-web  (Next.js, from apps/web/Dockerfile)
#   Cloud SQL  niftylens-db   (PostgreSQL 16)
#   Secret Manager for AUTH_SECRET, DATABASE_URL and any *_SECRET / *_PASSWORD you add.
#
# Run from the repository root, in Google Cloud Shell or anywhere gcloud is signed in:
#   ./deploy/gcp/deploy.sh                     # uses the gcloud default project
#   PROJECT_ID=my-proj ./deploy/gcp/deploy.sh
#   DRY_RUN=1 ./deploy/gcp/deploy.sh           # print the commands, change nothing
#
# Safe to re-run: existing resources are kept, and each run builds and deploys the current code.
# Optional settings (OAuth, SMTP, Razorpay, ...) go in deploy/gcp/web.env (see web.env.example).
# Full guide: deploy/gcp/README.md
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
REGION="${REGION:-asia-south1}"                 # Mumbai
DB_INSTANCE="${DB_INSTANCE:-niftylens-db}"
DB_TIER="${DB_TIER:-db-f1-micro}"               # smallest shared-core tier
DB_NAME="${DB_NAME:-niftylens}"
DB_USER="${DB_USER:-niftylens}"
API_SERVICE="${API_SERVICE:-niftylens-api}"
WEB_SERVICE="${WEB_SERVICE:-niftylens-web}"
REPO="${REPO:-niftylens}"                       # Artifact Registry repository
RUN_SA_NAME="${RUN_SA_NAME:-niftylens-run}"
BUILD_SA_NAME="${BUILD_SA_NAME:-niftylens-build}"
WEB_ENV_FILE="${WEB_ENV_FILE:-deploy/gcp/web.env}"
# Cloud Build region. "global" works on new projects, whose regional build quota is often zero.
BUILD_REGION="${BUILD_REGION:-global}"
DRY_RUN="${DRY_RUN:-0}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }
# Mutating commands go through run so DRY_RUN=1 only prints them.
run() {
  if [[ "$DRY_RUN" == 1 ]]; then { printf '[dry-run]'; printf ' %q' "$@"; echo; } >&2; else "$@"; fi
}
# Retry a mutating command: new APIs and service accounts take a few minutes to propagate.
retry() {
  local i
  for i in 1 2 3 4 5 6; do
    if run "$@"; then return 0; fi
    [[ "$DRY_RUN" == 1 || $i == 6 ]] && break
    echo "  ...not ready yet (attempt $i/6), retrying in 30 s" >&2
    sleep 30
  done
  die "command kept failing: $*"
}
# Read-only existence checks; in a dry run everything is treated as missing.
exists() { [[ "$DRY_RUN" != 1 ]] && "$@" >/dev/null 2>&1; }

[[ -f apps/web/Dockerfile && -f apps/api/Dockerfile ]] || die "run this from the NiftyLens repository root"
command -v gcloud >/dev/null || die "gcloud is not installed (use Google Cloud Shell, or install the Cloud SDK)"
[[ -n "$PROJECT_ID" ]] || die "no project: set PROJECT_ID=... or run 'gcloud config set project <id>'"
if [[ "$DRY_RUN" == 1 ]]; then
  PROJECT_NUMBER="${PROJECT_NUMBER:-123456789012}"
else
  [[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ]] \
    || die "gcloud is not signed in: run 'gcloud auth login'"
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
fi

G=(--project "$PROJECT_ID" --quiet)
REGISTRY="$REGION-docker.pkg.dev/$PROJECT_ID/$REPO"
TAG="$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"
RUN_SA="$RUN_SA_NAME@$PROJECT_ID.iam.gserviceaccount.com"
BUILD_SA="$BUILD_SA_NAME@$PROJECT_ID.iam.gserviceaccount.com"
SQL_CONN="$PROJECT_ID:$REGION:$DB_INSTANCE"
# Cloud Run's deterministic URLs, known before the first deploy.
API_URL="https://$API_SERVICE-$PROJECT_NUMBER.$REGION.run.app"
WEB_URL="https://$WEB_SERVICE-$PROJECT_NUMBER.$REGION.run.app"
# Custom domain set up by deploy/gcp/domain.sh: picked up from its certificate automatically.
DOMAIN="${DOMAIN:-}"
if [[ -z "$DOMAIN" && "$DRY_RUN" != 1 ]]; then
  DOMAIN="$(gcloud compute ssl-certificates describe niftylens-cert --global --project "$PROJECT_ID" \
    --format='value(managed.domains[0])' 2>/dev/null || true)"
fi
PUBLIC_URL="${DOMAIN:+https://$DOMAIN}"
PUBLIC_URL="${PUBLIC_URL:-$WEB_URL}"

log "Project $PROJECT_ID ($PROJECT_NUMBER), region $REGION, image tag $TAG"

# --------------------------------------------------------------------------- APIs
log "Enabling Google Cloud APIs (first run takes a minute or two)"
run gcloud services enable run.googleapis.com sqladmin.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com iam.googleapis.com "${G[@]}"

# A freshly enabled API can answer SERVICE_DISABLED for a few minutes. Wait until each one responds.
wait_for_api() { # label command...
  local label="$1" i; shift
  [[ "$DRY_RUN" == 1 ]] && return 0
  for i in $(seq 1 20); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    [[ $i == 1 ]] && echo "  waiting for the $label API to become ready (can take a few minutes)..."
    sleep 15
  done
  die "the $label API is still not ready after 5 minutes; wait a little and re-run this script"
}
wait_for_api "Artifact Registry" gcloud artifacts repositories list --location "$REGION" "${G[@]}"
wait_for_api "Secret Manager" gcloud secrets list --limit 1 "${G[@]}"
wait_for_api "Cloud SQL Admin" gcloud sql instances list --limit 1 "${G[@]}"
wait_for_api "Cloud Run" gcloud run services list --region "$REGION" --limit 1 "${G[@]}"
wait_for_api "IAM" gcloud iam service-accounts list --limit 1 "${G[@]}"

# --------------------------------------------------------------------------- Registry
if ! exists gcloud artifacts repositories describe "$REPO" --location "$REGION" "${G[@]}"; then
  log "Creating Artifact Registry repository $REPO"
  retry gcloud artifacts repositories create "$REPO" --repository-format docker \
    --location "$REGION" --description "NiftyLens images" "${G[@]}"
fi

# --------------------------------------------------------------------------- IAM
# Two dedicated service accounts, so nothing depends on the project's default accounts.
ensure_sa() { # name email display-name
  if ! exists gcloud iam service-accounts describe "$2" "${G[@]}"; then
    log "Creating service account $2"
    run gcloud iam service-accounts create "$1" --display-name "$3" "${G[@]}"
    [[ "$DRY_RUN" == 1 ]] || sleep 10   # new accounts take a moment to become usable in IAM
  fi
}
grant() { # email role...
  local sa="$1"; shift
  for role in "$@"; do
    retry gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$sa" \
      --role "$role" --condition None "${G[@]}" >/dev/null
  done
}
ensure_sa "$RUN_SA_NAME" "$RUN_SA" "NiftyLens Cloud Run"
ensure_sa "$BUILD_SA_NAME" "$BUILD_SA" "NiftyLens Cloud Build"
log "Granting roles (runtime: Cloud SQL + secrets; build: read source, push images, write logs)"
grant "$RUN_SA" roles/cloudsql.client roles/secretmanager.secretAccessor
grant "$BUILD_SA" roles/artifactregistry.writer roles/logging.logWriter roles/storage.objectViewer

# --------------------------------------------------------------------------- Secrets
secret_exists() { exists gcloud secrets describe "$1" "${G[@]}"; }
put_secret() { # name value: create the secret or add a new version
  if secret_exists "$1"; then
    printf '%s' "$2" | run gcloud secrets versions add "$1" --data-file - "${G[@]}" >/dev/null
  else
    printf '%s' "$2" | run gcloud secrets create "$1" --replication-policy automatic \
      --data-file - "${G[@]}" >/dev/null
  fi
}
random() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c "$1" || true; }

if ! secret_exists niftylens-auth-secret; then
  log "Generating AUTH_SECRET (shared by web and api)"
  put_secret niftylens-auth-secret "$(random 48)"
fi

# --------------------------------------------------------------------------- Cloud SQL
if ! exists gcloud sql instances describe "$DB_INSTANCE" "${G[@]}"; then
  log "Creating Cloud SQL instance $DB_INSTANCE ($DB_TIER). This takes 5 to 10 minutes."
  run gcloud sql instances create "$DB_INSTANCE" --database-version POSTGRES_16 \
    --edition ENTERPRISE --tier "$DB_TIER" --region "$REGION" \
    --storage-size 10 --storage-auto-increase --backup-start-time 21:00 "${G[@]}"
fi
if ! exists gcloud sql databases describe "$DB_NAME" --instance "$DB_INSTANCE" "${G[@]}"; then
  log "Creating database $DB_NAME"
  run gcloud sql databases create "$DB_NAME" --instance "$DB_INSTANCE" "${G[@]}"
fi
# The DB password lives only inside the DATABASE_URL secret. Create it (and the user) once;
# if the secret is missing, (re)set the password so the two always match.
if ! secret_exists niftylens-database-url; then
  DB_PASSWORD="$(random 32)"
  if exists gcloud sql users describe "$DB_USER" --instance "$DB_INSTANCE" "${G[@]}"; then
    log "Resetting password of database user $DB_USER"
    run gcloud sql users set-password "$DB_USER" --instance "$DB_INSTANCE" --password "$DB_PASSWORD" "${G[@]}"
  else
    log "Creating database user $DB_USER"
    run gcloud sql users create "$DB_USER" --instance "$DB_INSTANCE" --password "$DB_PASSWORD" "${G[@]}"
  fi
  # Unix socket that Cloud Run mounts at /cloudsql/<connection name>. Prisma and psycopg both
  # honour ?host=; the api drops the Prisma-only ?schema= itself.
  put_secret niftylens-database-url \
    "postgresql://$DB_USER:$DB_PASSWORD@localhost/$DB_NAME?host=/cloudsql/$SQL_CONN&schema=public"
fi

# --------------------------------------------------------------------------- Optional web settings
# deploy/gcp/web.env: KEY=VALUE lines. Keys ending in _SECRET or _PASSWORD go to Secret Manager,
# the rest become plain environment variables on the web service.
WEB_ENV_YAML="$(mktemp)"
trap 'rm -f "$WEB_ENV_YAML"' EXIT
yaml_kv() { local v="${2//\\/\\\\}"; v="${v//\"/\\\"}"; printf '%s: "%s"\n' "$1" "$v" >>"$WEB_ENV_YAML"; }
declare -A WEB_ENV=(
  [API_INTERNAL_URL]="$API_URL" [AUTH_URL]="$PUBLIC_URL" [APP_URL]="$PUBLIC_URL" [PAYMENTS_MODE]="mock"
)
WEB_SECRETS="DATABASE_URL=niftylens-database-url:latest,AUTH_SECRET=niftylens-auth-secret:latest"
if [[ -f "$WEB_ENV_FILE" ]]; then
  log "Reading optional settings from $WEB_ENV_FILE"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    key="${line%%=*}"; key="${key//[[:space:]]/}"; val="${line#*=}"
    [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "bad line in $WEB_ENV_FILE: $line"
    [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]] && val="${BASH_REMATCH[1]}"
    [[ -z "$val" ]] && continue
    if [[ "$key" =~ (_SECRET|_PASSWORD)$ ]]; then
      name="niftylens-$(tr 'A-Z_' 'a-z-' <<<"$key")"
      put_secret "$name" "$val"
      WEB_SECRETS+=",$key=$name:latest"
    else
      WEB_ENV[$key]="$val"
    fi
  done <"$WEB_ENV_FILE"
fi
for k in "${!WEB_ENV[@]}"; do yaml_kv "$k" "${WEB_ENV[$k]}"; done

# --------------------------------------------------------------------------- API
build() { # source-dir dockerfile image api-url
  run gcloud builds submit "$1" --config deploy/gcp/cloudbuild.yaml --region "$BUILD_REGION" \
    --service-account "projects/$PROJECT_ID/serviceAccounts/$BUILD_SA" \
    --substitutions "_DOCKERFILE=$2,_IMAGE=$3,_API_INTERNAL_URL=$4" "${G[@]}"
}

log "Building $API_SERVICE image with Cloud Build"
build apps/api Dockerfile "$REGISTRY/api:$TAG" ""

log "Deploying $API_SERVICE"
# One instance keeps a single, consistent mock market feed; 3600 s lets WebSockets stay open.
run gcloud run deploy "$API_SERVICE" --image "$REGISTRY/api:$TAG" --region "$REGION" \
  --service-account "$RUN_SA" --allow-unauthenticated \
  --add-cloudsql-instances "$SQL_CONN" \
  --set-secrets "DATABASE_URL=niftylens-database-url:latest,AUTH_SECRET=niftylens-auth-secret:latest" \
  --set-env-vars "^@^API_CORS_ORIGINS=$PUBLIC_URL,$WEB_URL@MARKET_DATA_PROVIDER=mock@MOCK_TICK_MS=1000@MOCK_ALWAYS_OPEN=true@MOCK_SEED=42@RISK_FREE_RATE=0.10" \
  --cpu 1 --memory 1Gi --min-instances 0 --max-instances 1 --timeout 3600 "${G[@]}"

# --------------------------------------------------------------------------- Web
log "Building $WEB_SERVICE image with Cloud Build (API URL is baked into the Next.js build)"
build . apps/web/Dockerfile "$REGISTRY/web:$TAG" "$API_URL"

log "Deploying $WEB_SERVICE (database migrations run on start)"
[[ "$DRY_RUN" == 1 ]] && { echo "[dry-run] env vars file:"; sed 's/^/    /' "$WEB_ENV_YAML"; }
run gcloud run deploy "$WEB_SERVICE" --image "$REGISTRY/web:$TAG" --region "$REGION" \
  --service-account "$RUN_SA" --allow-unauthenticated \
  --add-cloudsql-instances "$SQL_CONN" \
  --set-secrets "$WEB_SECRETS" --env-vars-file "$WEB_ENV_YAML" \
  --cpu 1 --memory 1Gi --min-instances 0 --max-instances 3 --timeout 3600 "${G[@]}"

cat <<EOF

$(printf '\033[1;32m')NiftyLens is deployed.$(printf '\033[0m')
  App:  $PUBLIC_URL
  API:  $API_URL/health

OAuth callback URLs to register (only if you add Google/GitHub login in $WEB_ENV_FILE):
  $PUBLIC_URL/api/auth/callback/google
  $PUBLIC_URL/api/auth/callback/github
Razorpay webhook URL (only with PAYMENTS_MODE=razorpay):
  $PUBLIC_URL/api/billing/webhook
Logs (verification emails are printed here until SMTP is set):
  gcloud run services logs read $WEB_SERVICE --region $REGION --project $PROJECT_ID
EOF
