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
#   STOREFRONT_SERVICE_NAME
#                      systemd unit running the Next.js storefront (default:
#                      unset = skip). AUD-C3-005: the storefront is a Node
#                      process, so a release that ships a new .next/ build must
#                      restart it or the old build keeps serving. Set this to
#                      the storefront unit (e.g. clothmarket-storefront).
#   HEALTH_URL         API health endpoint     (default http://127.0.0.1:3000/api/v1/health)
#   MIGRATION_CHECKOUT source checkout used to materialize the TAGGED tree
#                      (lockfile, workspace manifests, migration runner) into
#                      <release>/deps (default: this repo; must be on TAG).
#                      Dependencies are installed per-release; this checkout is
#                      never mutated.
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

for cmd in gh curl pg_dump pnpm node; do
  command -v "$cmd" >/dev/null 2>&1 || die "$cmd not found on PATH"
done

# SYS-DEP-004: enforce the runtime version contract before touching anything.
# CI pins Node 24 and pnpm 11.7.0 (root packageManager); every workspace package
# declares engines.node >=22.18.0. An operator on Node 18 used to get opaque
# install/build/runtime failures (or subtle engine-dependent behavior).
NODE_VERSION=$(node -p 'process.versions.node')
node -e 'const [maj, min] = process.versions.node.split(".").map(Number); if (maj < 22 || (maj === 22 && min < 18)) { console.error(`ERROR: Node ${process.versions.node} is below the required >=22.18.0 (contract: Node 24 LTS, pnpm 11.7.0 via corepack)`); process.exit(1); }'
PNPM_VERSION=$(pnpm --version)
if ! printf '%s\n%s\n' "11.7.0" "$PNPM_VERSION" | sort -V -C; then
  die "pnpm $PNPM_VERSION is older than the required 11.7.0 (contract: Node 24 LTS, pnpm 11.7.0 via corepack)"
fi
log "runtime contract ok: node $NODE_VERSION, pnpm $PNPM_VERSION"
case "$NODE_VERSION" in
  24.*) : ;;
  *) log "WARNING: Node $NODE_VERSION differs from the pinned CI/deploy target (Node 24 LTS)" ;;
esac

RELEASE_DIR="$APP_DIR/releases/$TAG"
mkdir -p "$RELEASE_DIR"
log "downloading release assets for $TAG"
gh release download "$TAG" --dir "$RELEASE_DIR" --pattern '*' --clobber
[ -f "$RELEASE_DIR/SHA256SUMS.txt" ] || die "SHA256SUMS.txt missing from release $TAG"
( cd "$RELEASE_DIR" && sha256sum -c SHA256SUMS.txt ) || die "release checksum verification failed"

# AUD-C3-006: verify the checkout is EXACTLY on the release tag BEFORE the
# backup/migrate steps — migrating the wrong revision is forward-only and
# cannot be undone by the code rollback path. A mismatch is fatal here (the
# operator checks out the tag and re-runs), not a post-hoc warning.
[ -d "$MIGRATION_CHECKOUT/apps/api" ] || die "MIGRATION_CHECKOUT does not contain apps/api"
if [ -d "$MIGRATION_CHECKOUT/.git" ]; then
  checkout_tag=$(git -C "$MIGRATION_CHECKOUT" describe --tags --exact-match 2>/dev/null || true)
  if [ "$checkout_tag" != "$TAG" ]; then
    die "MIGRATION_CHECKOUT is at '${checkout_tag:-unknown}', not $TAG — check out $TAG there (git -C $MIGRATION_CHECKOUT checkout $TAG) and re-run."
  fi
else
  log "WARNING: MIGRATION_CHECKOUT is not a git checkout — tag provenance cannot be verified."
fi

log "unpacking artifacts into $RELEASE_DIR/app"
mkdir -p "$RELEASE_DIR/app"
tar -xzf "$RELEASE_DIR/clothmarket-api-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=api
tar -xzf "$RELEASE_DIR/clothmarket-storefront-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=storefront
tar -xzf "$RELEASE_DIR/clothmarket-dashboard-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=dashboard
tar -xzf "$RELEASE_DIR/clothmarket-admin-$TAG.tar.gz" -C "$RELEASE_DIR/app" --one-top-level=admin

# AUD-C2-003 / SYS-DEP-002: the tarballs carry BUILT output only (no
# node_modules), so an unpacked release cannot boot. Provision dependencies
# INTO the release directory from the TAGGED manifests and with a per-release
# pnpm store. The previous implementation installed into the shared
# MIGRATION_CHECKOUT and symlinked its node_modules into every release, which
# mutated the running release in place on each deploy and rewrote every
# previously deployed release's dependency tree — so a rollback ran old code
# against new dependencies. A release-private deps dir + store makes each
# release immutable and reproducible from its own lockfile.
#
# AUD-C4-005: provisioning runs BEFORE backup/migrate: migrate:super runs via
# ts-node (a devDependency), so on a fresh checkout it would fail with
# 'ts-node: not found' if the install had not happened yet. NODE_ENV is
# explicitly unset for the install — deploy hosts conventionally export
# NODE_ENV=production, and pnpm would then omit devDependencies, leaving
# ts-node unavailable for every subsequent migrate.
DEPS_DIR="$RELEASE_DIR/deps"
STORE_DIR="$RELEASE_DIR/.pnpm-store"
log "provisioning release-private dependencies in $DEPS_DIR"
mkdir -p "$DEPS_DIR"
if git -C "$MIGRATION_CHECKOUT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  # Materialize the EXACT tagged tree (lockfile + workspace manifests + the
  # migration runner), not whatever the checkout's working tree happens to
  # contain. Provenance was verified above via describe --exact-match.
  git -C "$MIGRATION_CHECKOUT" archive --format=tar "$TAG" | tar -xf - -C "$DEPS_DIR"
else
  ( cd "$MIGRATION_CHECKOUT" && tar \
      --exclude='./node_modules' --exclude='./.git' --exclude='./dist' \
      --exclude='./.next' --exclude='./backups' --exclude='./audit-artifacts' \
      -cf - . ) | tar -xf - -C "$DEPS_DIR"
fi
[ -f "$DEPS_DIR/pnpm-lock.yaml" ] || die "tag $TAG has no pnpm-lock.yaml; cannot provision dependencies"
( cd "$DEPS_DIR" && env -u NODE_ENV pnpm install --frozen-lockfile --store-dir "$STORE_DIR" )
for app in api storefront; do
  ln -sfn "$DEPS_DIR/apps/$app/node_modules" "$RELEASE_DIR/app/$app/node_modules"
  [ -e "$RELEASE_DIR/app/$app/node_modules" ] || die "node_modules missing for $app after provisioning"
done
log "dashboard/admin are STATIC builds — serve with any static server (nginx or 'pnpm exec serve'), e.g. point the dashboard vhost at $RELEASE_DIR/app/dashboard/dist"

log "backing up the database before migrating"
bash "$SCRIPT_DIR/pg-backup.sh"

log "applying migrations (forward-only; restore on failure)"
# Migrate from the release-private deps tree so the migration runner and its
# ts-node devDependency come from the release's own lockfile, not the shared
# checkout (which the next deploy will mutate).
( cd "$DEPS_DIR/apps/api" && NODE_ENV=production pnpm migrate:super )

PREVIOUS=$(readlink "$APP_DIR/current" 2>/dev/null || true)
log "switching current -> $RELEASE_DIR (previous: ${PREVIOUS:-none})"
ln -sfn "$RELEASE_DIR" "$APP_DIR/current"

if [ -n "$SERVICE_NAME" ]; then
  log "restarting $SERVICE_NAME"
  sudo systemctl restart "$SERVICE_NAME"
fi

# AUD-C3-005: the storefront payload is a Node SSR process (`next start`), not
# a static host. Without this restart a release would keep serving the previous
# build from the switched `current` symlink. Opt-in via STOREFRONT_SERVICE_NAME
# so hosts without a storefront unit remain unaffected.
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
if [ "$healthy" != "1" ]; then
  log "HEALTH GATE FAILED"
  log "Roll back with: bash scripts/rollback-release.sh ${PREVIOUS:+$(basename "$PREVIOUS")}"
  exit 1
fi
log "deployed $TAG successfully"
