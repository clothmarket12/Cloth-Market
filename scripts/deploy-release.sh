#!/usr/bin/env bash
# 6.26 (DEV-015): deploy a published release artifact. Run this ON THE DEPLOY
# HOST from a repository checkout (it reuses scripts/pg-backup.sh). CI uses it
# through deploy.yml behind the `production` Environment approval gate.
#
#   bash scripts/deploy-release.sh v1.2.3
#
# Environment:
#   APP_DIR            release root            (default /opt/clothmarket)
#   SERVICE_NAME       systemd unit to restart (default clothmarket-api; set
#                      to an empty string to skip)
#   HEALTH_URL         API health endpoint     (default http://127.0.0.1:3000/api/v1/health)
#   MIGRATION_CHECKOUT repo checkout used to run migrate:super (default: this repo)
#   DEPLOY_HOST        only "localhost"/"127.0.0.1" is supported here; remote
#                      SSH transport is DEFERRED (needs DEPLOY_SSH_KEY and
#                      host access — see docs/Deployment-Runbook.md).
#
# Requires: gh (authenticated), PostgreSQL client tools, curl, pnpm on PATH.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

TAG=${1:-}
APP_DIR=${APP_DIR:-/opt/clothmarket}
SERVICE_NAME=${SERVICE_NAME-clothmarket-api}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000/api/v1/health}
MIGRATION_CHECKOUT=${MIGRATION_CHECKOUT:-$ROOT_DIR}

log() { printf '%s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

[ -n "$TAG" ] || die "usage: deploy-release.sh <tag>"
[[ "$TAG" =~ ^v[0-9][0-9A-Za-z._-]*$ ]] || die "invalid tag: $TAG"

case "${DEPLOY_HOST:-localhost}" in
  localhost|127.0.0.1|::1) : ;;
  *)
    die "remote DEPLOY_HOST=$DEPLOY_HOST is DEFERRED: SSH transport and the production host are not provisioned. See docs/Deployment-Runbook.md."
    ;;
esac

for cmd in gh curl pg_dump; do
  command -v "$cmd" >/dev/null 2>&1 || die "$cmd not found on PATH"
done

RELEASE_DIR="$APP_DIR/releases/$TAG"
mkdir -p "$RELEASE_DIR"
log "downloading release assets for $TAG"
gh release download "$TAG" --dir "$RELEASE_DIR" --pattern '*' --clobber
[ -f "$RELEASE_DIR/SHA256SUMS.txt" ] || die "SHA256SUMS.txt missing from release $TAG"
( cd "$RELEASE_DIR" && sha256sum -c SHA256SUMS.txt ) || die "release checksum verification failed"

log "backing up the database before migrating"
bash "$SCRIPT_DIR/pg-backup.sh"

log "applying migrations (forward-only; restore on failure)"
[ -d "$MIGRATION_CHECKOUT/apps/api" ] || die "MIGRATION_CHECKOUT does not contain apps/api"
( cd "$MIGRATION_CHECKOUT/apps/api" && NODE_ENV=production pnpm migrate:super )

log "unpacking artifacts into $RELEASE_DIR/app"
mkdir -p "$RELEASE_DIR/app"
tar -xzf "$RELEASE_DIR/clothmarket-api-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=api
tar -xzf "$RELEASE_DIR/clothmarket-storefront-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=storefront
tar -xzf "$RELEASE_DIR/clothmarket-dashboard-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=dashboard
tar -xzf "$RELEASE_DIR/clothmarket-admin-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=admin

PREVIOUS=$(readlink "$APP_DIR/current" 2>/dev/null || true)
log "switching current -> $RELEASE_DIR (previous: ${PREVIOUS:-none})"
ln -sfn "$RELEASE_DIR" "$APP_DIR/current"

if [ -n "$SERVICE_NAME" ]; then
  log "restarting $SERVICE_NAME"
  sudo systemctl restart "$SERVICE_NAME"
fi

log "health gate: $HEALTH_URL"
healthy=0
for _ in $(seq 1 30); do
  if curl -sf "$HEALTH_URL" >/dev/null; then healthy=1; break; fi
  sleep 1
done
if [ "$healthy" != "1" ]; then
  log "HEALTH GATE FAILED"
  log "Roll back with: bash scripts/rollback-release.sh ${PREVIOUS:+$(basename "$PREVIOUS")}"
  exit 1
fi
log "deployed $TAG successfully"
