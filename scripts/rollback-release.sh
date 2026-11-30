#!/usr/bin/env bash
# 6.26 (DEV-015): roll a deployment back to a previously deployed release.
# Run ON THE DEPLOY HOST. Code-only rollback is the default; a database
# rollback is opt-in because it is destructive.
#
#   bash scripts/rollback-release.sh v1.2.2
#   bash scripts/rollback-release.sh v1.2.2 --with-db-restore --backup backups/clothmarket_<ts>.dump
#
# Migrations are forward-only: if the newer release applied a migration, a
# code-only rollback may be incompatible. In that case use --with-db-restore:
# it restores the backup into a NEW database and prints the switchover step
# (scripts/pg-restore.sh never auto-cutover). Set CONFIRM_ROLLBACK=yes to run
# that path non-interactively.
#
# Environment: APP_DIR, SERVICE_NAME, HEALTH_URL (see deploy-release.sh).
#   STOREFRONT_SERVICE_NAME  systemd unit running the Next.js storefront
#                      (default: unset = skip). AUD-C4-006: mirrors the
#                      deploy-side opt-in restart (AUD-C3-005) — without it
#                      the still-running SSR process keeps serving the newer
#                      build against the rolled-back API.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

TAG=""
WITH_DB_RESTORE=0
BACKUP_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --with-db-restore) WITH_DB_RESTORE=1; shift ;;
    --backup) BACKUP_FILE=${2:?--backup needs a value}; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    -*) printf 'ERROR: unknown argument: %s\n' "$1" >&2; exit 1 ;;
    *) [ -z "$TAG" ] && TAG=$1 || { printf 'ERROR: unexpected argument: %s\n' "$1" >&2; exit 1; }; shift ;;
  esac
done

APP_DIR=${APP_DIR:-/opt/clothmarket}
SERVICE_NAME=${SERVICE_NAME-clothmarket-api}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000/api/v1/health}

log() { printf '%s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

[ -n "$TAG" ] || die "usage: rollback-release.sh <previous-tag> [--with-db-restore --backup FILE]"
[[ "$TAG" =~ ^v[0-9][0-9A-Za-z._-]*$ ]] || die "invalid tag: $TAG"

RELEASE_DIR="$APP_DIR/releases/$TAG"
[ -d "$RELEASE_DIR/app" ] || die "release $TAG is not present at $RELEASE_DIR (deploy it once, or restore from an artifact)"

# SYS-DEP-002: a release provisioned by the current deploy-release.sh is
# self-contained ($RELEASE_DIR/deps + a release-private store), so its
# node_modules survives later deploys. Releases deployed by the OLD script
# symlinked a shared checkout, which every subsequent deploy mutated. If a
# target's dependencies are missing or dangling, re-install them from the
# target's OWN lockfile before restarting — never run old code on another
# tag's dependency versions.
for app in api storefront; do
  [ -d "$RELEASE_DIR/app/$app" ] || continue
  if [ -e "$RELEASE_DIR/app/$app/node_modules" ]; then
    continue
  fi
  if [ -f "$RELEASE_DIR/deps/pnpm-lock.yaml" ]; then
    command -v pnpm >/dev/null 2>&1 || die "pnpm not found on PATH (needed to re-provision $TAG dependencies)"
    log "re-provisioning $TAG dependencies from its own lockfile"
    ( cd "$RELEASE_DIR/deps" && env -u NODE_ENV pnpm install --frozen-lockfile --store-dir "$RELEASE_DIR/.pnpm-store" ) \
      || die "dependency re-provisioning failed for $TAG"
    ln -sfn "$RELEASE_DIR/deps/apps/$app/node_modules" "$RELEASE_DIR/app/$app/node_modules"
    [ -e "$RELEASE_DIR/app/$app/node_modules" ] || die "node_modules still missing for $app after re-provisioning"
  else
    die "release $TAG has no provisioned dependencies ($RELEASE_DIR/app/$app/node_modules) and no deps/pnpm-lock.yaml; redeploy it with the current deploy-release.sh before rolling back"
  fi
done

if [ "$WITH_DB_RESTORE" = "1" ]; then
  [ -n "$BACKUP_FILE" ] || die "--backup FILE is required with --with-db-restore"
  [ -f "$BACKUP_FILE" ] || die "backup not found: $BACKUP_FILE"
  [ "${CONFIRM_ROLLBACK:-}" = "yes" ] || die "database rollback is destructive; re-run with CONFIRM_ROLLBACK=yes"
  log "restoring $BACKUP_FILE into a scratch database (no auto-cutover)"
  bash "$SCRIPT_DIR/pg-restore.sh" --dump "$BACKUP_FILE" --target-db clothmarket_rollback
  log "After verifying, point DATABASE_URL at clothmarket_rollback (or rename databases), then restart the API."
fi

PREVIOUS=$(readlink "$APP_DIR/current" 2>/dev/null || true)
log "switching current -> $RELEASE_DIR (was: ${PREVIOUS:-none})"
ln -sfn "$RELEASE_DIR" "$APP_DIR/current"

if [ -n "$SERVICE_NAME" ]; then
  log "restarting $SERVICE_NAME"
  sudo systemctl restart "$SERVICE_NAME"
fi

# AUD-C4-006: the storefront payload is a Node SSR process (`next start`), so
# the rollback must restart it too or it keeps serving the newer build from
# memory against the rolled-back API. Opt-in via STOREFRONT_SERVICE_NAME,
# mirroring deploy-release.sh (AUD-C3-005).
if [ -n "${STOREFRONT_SERVICE_NAME:-}" ]; then
  log "restarting storefront unit $STOREFRONT_SERVICE_NAME"
  sudo systemctl restart "$STOREFRONT_SERVICE_NAME"
fi

log "health gate: $HEALTH_URL"
healthy=0
for _ in $(seq 1 30); do
  if curl -sf "$HEALTH_URL" >/dev/null; then healthy=1; break; fi
  sleep 1
done
[ "$healthy" = "1" ] || die "health gate failed after rollback to $TAG"
log "rolled back to $TAG"
