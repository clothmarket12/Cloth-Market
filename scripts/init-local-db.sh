#!/usr/bin/env bash
# 6.29 (DEV-023/SEC-009): one command for a new developer —
#   1. create .env from .env.example when missing,
#   2. generate a PRIVATE Postgres password (hex, URL-safe) when the value is
#      empty or still a placeholder, sync it into DATABASE_URL,
#   3. start the loopback-bound docker-compose Postgres.
#
#   bash scripts/init-local-db.sh [--no-up] [--env-file PATH] [--force]
#
# It never prints the password and never overwrites a real existing password.
# --force is required when .env already has a real DATABASE_URL but no
# POSTGRES_PASSWORD (an existing database must be rotated first — see
# docs/Credential-Rotation.md §1).
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

ENV_FILE="$ROOT_DIR/.env"
START=1
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-up) START=0; shift ;;
    --force) FORCE=1; shift ;;
    --env-file) ENV_FILE=${2:?--env-file needs a value}; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) printf 'ERROR: unknown argument: %s\n' "$1" >&2; exit 1 ;;
  esac
done

log() { printf '%s\n' "$*" >&2; }

CREATED_ENV=0
if [ ! -f "$ENV_FILE" ]; then
  if [ "$ENV_FILE" = "$ROOT_DIR/.env" ] && [ -f "$ROOT_DIR/.env.example" ]; then
    cp "$ROOT_DIR/.env.example" "$ENV_FILE"
    CREATED_ENV=1
    log "created $ENV_FILE from .env.example"
  else
    printf 'ERROR: %s does not exist (and no .env.example to copy)\n' "$ENV_FILE" >&2
    exit 1
  fi
fi

read_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r'; }

CURRENT=$(read_value POSTGRES_PASSWORD)
DB_URL_NOW=$(read_value DATABASE_URL)
is_placeholder() {
  case "$1" in
    ''|REPLACE_WITH*|'<generate'*|'<your'*|change-me*|dev-secret*|clothmarket_dev) return 0 ;;
    *) return 1 ;;
  esac
}

# Safety for EXISTING environments: generating a new password and rewriting
# DATABASE_URL would lock the app out of a database whose role still has the
# old password. Refuse unless the URL is also a template (or --force is given).
if [ "$CREATED_ENV" = "0" ] && [ "$FORCE" = "0" ] && is_placeholder "$CURRENT"; then
  case "$DB_URL_NOW" in
    *REPLACE_WITH*|*'<generate'*|*'<your'*|'') : ;;
    *)
      cat >&2 <<'EOF'
ERROR: .env already has a real DATABASE_URL but no POSTGRES_PASSWORD.

Generating a new password here would not change the existing database role
and would break the app. Either:
  - rotate the role first (docs/Credential-Rotation.md §1), then set
    POSTGRES_PASSWORD to the same value, or
  - re-run with --force to generate a new password and rewrite DATABASE_URL
    (you must then ALTER ROLE on the existing database).
EOF
      exit 1
      ;;
  esac
fi

if is_placeholder "$CURRENT"; then
  if command -v openssl >/dev/null 2>&1; then
    NEW_PASSWORD=$(openssl rand -hex 24)
  elif command -v node >/dev/null 2>&1; then
    NEW_PASSWORD=$(node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('hex'))")
  else
    NEW_PASSWORD=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
  fi
  [ ${#NEW_PASSWORD} -ge 32 ] || { log "ERROR: generated password is too short"; exit 1; }

  TMP=$(mktemp)
  # Replace or append POSTGRES_PASSWORD, and rewrite the DATABASE_URL password
  # (hex is URL-safe, so no percent-encoding needed).
  awk -v pw="$NEW_PASSWORD" '
    /^POSTGRES_PASSWORD=/ { print "POSTGRES_PASSWORD=" pw; seen=1; next }
    {
      if ($0 ~ /^DATABASE_URL=postgres:\/\/clothmarket:/) {
        sub(/^DATABASE_URL=postgres:\/\/clothmarket:[^@]*@/, "DATABASE_URL=postgres://clothmarket:" pw "@")
      }
      print
    }
    END { if (!seen) print "POSTGRES_PASSWORD=" pw }
  ' "$ENV_FILE" > "$TMP"
  mv "$TMP" "$ENV_FILE"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  log "generated a new POSTGRES_PASSWORD and synced DATABASE_URL in $ENV_FILE"
else
  log "POSTGRES_PASSWORD already set in $ENV_FILE; leaving it unchanged"
  # Keep DATABASE_URL consistent with the existing password if it is still a
  # template value.
  DB_URL=$(read_value DATABASE_URL)
  case "$DB_URL" in
    *REPLACE_WITH*|*'<generate'*|*'<your'*)
      TMP=$(mktemp)
      awk -v pw="$CURRENT" '
        /^DATABASE_URL=postgres:\/\/clothmarket:/ { sub(/^DATABASE_URL=postgres:\/\/clothmarket:[^@]*@/, "DATABASE_URL=postgres://clothmarket:" pw "@") }
        { print }
      ' "$ENV_FILE" > "$TMP"
      mv "$TMP" "$ENV_FILE"
      chmod 600 "$ENV_FILE" 2>/dev/null || true
      log "synced DATABASE_URL with the existing POSTGRES_PASSWORD"
      ;;
  esac
fi

if [ "$START" = "1" ]; then
  command -v docker >/dev/null 2>&1 || {
    log "docker not found; start Postgres yourself or re-run with --no-up"
    exit 1
  }
  log "starting docker-compose Postgres (127.0.0.1:5432)"
  ( cd "$ROOT_DIR" && docker compose up -d postgres )
fi
log "done"
