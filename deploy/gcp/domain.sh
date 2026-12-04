#!/usr/bin/env bash
# Serve NiftyLens on your own domain through a global external Application Load Balancer
# (Google's recommended way for Cloud Run in asia-south1, where Cloud Run domain mappings
# are not offered). Includes a Google-managed SSL certificate, http -> https and
# www -> apex redirects. WebSockets and login cookies pass through unchanged.
#
# Run after deploy.sh has deployed niftylens-web, from the repository root:
#   ./deploy/gcp/domain.sh nifty-lens.com
#   DRY_RUN=1 ./deploy/gcp/domain.sh nifty-lens.com     # print the commands only
#
# It prints the DNS records to add at your registrar, then points the app's AUTH_URL/APP_URL at
# https://<domain>. deploy.sh detects the domain on later runs, so nothing else to configure.
# Cost: about $18/month for the load balancer's forwarding rules, plus traffic.
set -euo pipefail

DOMAIN="${1:-${DOMAIN:-}}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#www.}"; DOMAIN="${DOMAIN%/}"
PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
REGION="${REGION:-asia-south1}"
WEB_SERVICE="${WEB_SERVICE:-niftylens-web}"
DRY_RUN="${DRY_RUN:-0}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }
run() {
  if [[ "$DRY_RUN" == 1 ]]; then { printf '[dry-run]'; printf ' %q' "$@"; echo; } >&2; else "$@"; fi
}
exists() { [[ "$DRY_RUN" != 1 ]] && "$@" >/dev/null 2>&1; }

[[ "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "usage: $0 your-domain.com"
[[ -n "$PROJECT_ID" ]] || die "no project: set PROJECT_ID=... or run 'gcloud config set project <id>'"
G=(--project "$PROJECT_ID" --quiet)
WWW="www.$DOMAIN"

if [[ "$DRY_RUN" != 1 ]]; then
  gcloud run services describe "$WEB_SERVICE" --region "$REGION" "${G[@]}" >/dev/null 2>&1 \
    || die "Cloud Run service $WEB_SERVICE not found in $REGION: run ./deploy/gcp/deploy.sh first"
fi

log "Enabling the Compute Engine API (load balancer)"
run gcloud services enable compute.googleapis.com "${G[@]}"
if [[ "$DRY_RUN" != 1 ]]; then
  for i in $(seq 1 20); do
    gcloud compute addresses list --global --limit 1 "${G[@]}" >/dev/null 2>&1 && break
    [[ $i == 1 ]] && echo "  waiting for the Compute Engine API to become ready..."
    [[ $i == 20 ]] && die "Compute Engine API still not ready; wait a few minutes and re-run"
    sleep 15
  done
fi

if ! exists gcloud compute addresses describe niftylens-ip --global "${G[@]}"; then
  log "Reserving a static IP address"
  run gcloud compute addresses create niftylens-ip --global --ip-version IPV4 "${G[@]}"
fi
if [[ "$DRY_RUN" == 1 ]]; then
  IP=203.0.113.10
else
  IP="$(gcloud compute addresses describe niftylens-ip --global --format='value(address)' "${G[@]}")"
fi

if ! exists gcloud compute network-endpoint-groups describe niftylens-web-neg --region "$REGION" "${G[@]}"; then
  log "Pointing the load balancer at Cloud Run ($WEB_SERVICE)"
  run gcloud compute network-endpoint-groups create niftylens-web-neg --region "$REGION" \
    --network-endpoint-type serverless --cloud-run-service "$WEB_SERVICE" "${G[@]}"
fi
if ! exists gcloud compute backend-services describe niftylens-web-backend --global "${G[@]}"; then
  run gcloud compute backend-services create niftylens-web-backend --global \
    --load-balancing-scheme EXTERNAL_MANAGED "${G[@]}"
  run gcloud compute backend-services add-backend niftylens-web-backend --global \
    --network-endpoint-group niftylens-web-neg --network-endpoint-group-region "$REGION" "${G[@]}"
fi

# Certificates can't change domains in place; a different domain gets a new certificate.
CERT="niftylens-cert"
if exists gcloud compute ssl-certificates describe "$CERT" --global "${G[@]}"; then
  have="$(gcloud compute ssl-certificates describe "$CERT" --global --format='value(managed.domains[0])' "${G[@]}")"
  [[ "$have" == "$DOMAIN" ]] || die "certificate $CERT is for $have; delete the load balancer pieces first (see README)"
else
  log "Requesting a Google-managed SSL certificate for $DOMAIN and $WWW"
  run gcloud compute ssl-certificates create "$CERT" --global --domains "$DOMAIN,$WWW" "${G[@]}"
fi

# URL maps: https serves the app on the apex and redirects www; http redirects to https.
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cat >"$TMP/https.yaml" <<EOF
name: niftylens-urlmap
defaultService: https://www.googleapis.com/compute/v1/projects/$PROJECT_ID/global/backendServices/niftylens-web-backend
hostRules:
  - hosts: ["$WWW"]
    pathMatcher: www
pathMatchers:
  - name: www
    defaultUrlRedirect:
      hostRedirect: "$DOMAIN"
      redirectResponseCode: MOVED_PERMANENTLY_DEFAULT
      stripQuery: false
EOF
cat >"$TMP/http.yaml" <<EOF
name: niftylens-http-redirect
defaultUrlRedirect:
  httpsRedirect: true
  redirectResponseCode: MOVED_PERMANENTLY_DEFAULT
  stripQuery: false
EOF
log "Configuring routing (www -> $DOMAIN, http -> https)"
run gcloud compute url-maps import niftylens-urlmap --global --source "$TMP/https.yaml" "${G[@]}"
run gcloud compute url-maps import niftylens-http-redirect --global --source "$TMP/http.yaml" "${G[@]}"

if ! exists gcloud compute target-https-proxies describe niftylens-https-proxy --global "${G[@]}"; then
  run gcloud compute target-https-proxies create niftylens-https-proxy --global \
    --url-map niftylens-urlmap --ssl-certificates "$CERT" "${G[@]}"
fi
if ! exists gcloud compute target-http-proxies describe niftylens-http-proxy --global "${G[@]}"; then
  run gcloud compute target-http-proxies create niftylens-http-proxy --global \
    --url-map niftylens-http-redirect "${G[@]}"
fi
for p in https:443 http:80; do
  name="niftylens-${p%%:*}"
  if ! exists gcloud compute forwarding-rules describe "$name" --global "${G[@]}"; then
    log "Opening port ${p#*:}"
    run gcloud compute forwarding-rules create "$name" --global --load-balancing-scheme EXTERNAL_MANAGED \
      --address niftylens-ip --ports "${p#*:}" "--target-${p%%:*}-proxy" "niftylens-${p%%:*}-proxy" "${G[@]}"
  fi
done

log "Pointing the app's sign-in and email links at https://$DOMAIN"
run gcloud run services update "$WEB_SERVICE" --region "$REGION" \
  --update-env-vars "AUTH_URL=https://$DOMAIN,APP_URL=https://$DOMAIN" "${G[@]}"

cat <<EOF

$(printf '\033[1;32m')Load balancer is ready. Now add these DNS records at your domain registrar:$(printf '\033[0m')

  Type  Name / Host   Value
  A     @             $IP
  A     www           $IP

Remove any other A, AAAA or CNAME records for @ and www (for example a registrar parking page).

The SSL certificate is issued automatically once DNS points here: usually 15 to 60 minutes,
sometimes a few hours. Check with:
  gcloud compute ssl-certificates describe $CERT --global --format='value(managed.status,managed.domainStatus)'
When it says ACTIVE, open https://$DOMAIN

If you use Google/GitHub login, add these callback URLs in their consoles:
  https://$DOMAIN/api/auth/callback/google
  https://$DOMAIN/api/auth/callback/github
EOF
