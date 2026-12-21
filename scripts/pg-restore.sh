#!/usr/bin/env bash
# 6.27 (DEV-016): restore a pg-backup.sh dump into a SCRATCH database and
# verify it — table-list parity plus per-table row-count parity against the
# live source. Switchover is deliberately left to the operator; this script
# never touches the source database.
#
#   ./scripts/pg-restore.sh --dump backups/clothmarket_<ts>.dump \
#       [--target-db clothmarket_restore] [--source-url URL] [--admin-url URL]
#
# Admin connection: PG_SUPER_URL from the environment/.env (needed to CREATE
# DATABASE), else derived from the source URL by swapping the database path to
# /postgres. Source counts use PG_BACKUP_URL -> PG_SUPER_URL -> DATABASE_URL
# (the unrestricted backup role), so RLS-protected tables are included.
#
# Requires: psql, pg_restore, pg_dump-adjacent client tools on PATH.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

DUMP_FILE=""
TARGET_DB="clothmarket_restore"

log() { printf '%s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

env_value() {
  # Environment first, then the repo-root .env (never sourced).
  local v
  v=$(printenv "$1" 2>/dev/null || true)
  if [ -n "$v" ]; then printf '%s' "$v"; return 0; fi
  [ -f "$ROOT_DIR/.env" ] || return 0
  sed -n "s/^$1=//p" "$ROOT_DIR/.env" | tail -n 1 | tr -d '\r'
}

url_without_query() { printf '%s' "${1%%\?*}"; }
url_base() { # scheme://user:pass@host:port  (drops the database path)
  local u
  u=$(url_without_query "$1")
  printf '%s' "${u%/*}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP_FILE=${2:?--dump needs a value}; shift 2 ;;
    --target-db) TARGET_DB=${2:?--target-db needs a value}; shift 2 ;;
    --source-url) SOURCE_URL=${2:?--source-url needs a value}; shift 2 ;;
    --admin-url) ADMIN_URL=${2:?--admin-url needs a value}; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    -*) die "unknown argument: $1" ;;
    *) [ -z "$DUMP_FILE" ] && DUMP_FILE=$1 || die "unexpected argument: $1"; shift ;;
  esac
done

[ -n "$DUMP_FILE" ] || die "--dump is required"
[ -f "$DUMP_FILE" ] || die "dump file not found: $DUMP_FILE"
case "$TARGET_DB" in
  *[!a-z0-9_]*|'') die "target database name must match [a-z0-9_]+ (got '$TARGET_DB')" ;;
esac

if [ -z "${SOURCE_URL:-}" ]; then SOURCE_URL=$(env_value PG_BACKUP_URL); fi
if [ -z "${SOURCE_URL:-}" ]; then SOURCE_URL=$(env_value PG_SUPER_URL); fi
if [ -z "${SOURCE_URL:-}" ]; then SOURCE_URL=${DATABASE_URL:-}; fi
[ -n "${SOURCE_URL:-}" ] || die "no source URL: pass --source-url or set PG_BACKUP_URL/PG_SUPER_URL/DATABASE_URL"
export SOURCE_URL

if [ -z "${ADMIN_URL:-}" ]; then
  ADMIN_URL=$(env_value PG_SUPER_URL)
fi
if [ -z "${ADMIN_URL:-}" ]; then
  # Fall back to the source server's maintenance database.
  ADMIN_URL="$(url_base "$SOURCE_URL")/postgres"
  log "PG_SUPER_URL not set; using derived admin URL (may lack CREATEDB)"
fi

SOURCE_DB=$(basename "$(url_without_query "$SOURCE_URL")")
[ "$TARGET_DB" != "$SOURCE_DB" ] || die "target database must differ from the source database ($SOURCE_DB)"

command -v psql >/dev/null 2>&1 || die "psql not found on PATH"
command -v pg_restore >/dev/null 2>&1 || die "pg_restore not found on PATH"

TARGET_URL="$(url_base "$SOURCE_URL")/$TARGET_DB"
umask 077
WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

psql_a() { psql --no-psqlrc --quiet --no-align --tuples-only --set=ON_ERROR_STOP=1 "$@"; }

log "creating scratch database '$TARGET_DB'"
psql_a --dbname "$ADMIN_URL" -c "DROP DATABASE IF EXISTS \"$TARGET_DB\" WITH (FORCE);"
psql_a --dbname "$ADMIN_URL" -c "CREATE DATABASE \"$TARGET_DB\";"

log "restoring $DUMP_FILE"
# --no-owner/--no-privileges keeps a drill restorable into a cluster that may
# not have the production role set; data + schema parity is what we verify.
# pg_dump from newer client versions may emit SET transaction_timeout, which is
# not a valid parameter on PostgreSQL 16; filter it out while preserving
# fail-fast behavior via psql ON_ERROR_STOP.
pg_restore --no-owner --no-privileges --file=- "$DUMP_FILE" | \
  grep -v "transaction_timeout" | \
  psql --no-psqlrc --set=ON_ERROR_STOP=1 --dbname "$TARGET_URL" > /dev/null

TABLES_SQL="select table_schema || '.' || table_name from information_schema.tables \
where table_schema = 'public' and table_type = 'BASE TABLE' order by 1;"
psql_a --dbname "$SOURCE_URL" -c "$TABLES_SQL" > "$WORK_DIR/source_tables"
psql_a --dbname "$TARGET_URL" -c "$TABLES_SQL" > "$WORK_DIR/target_tables"

if ! diff -u "$WORK_DIR/source_tables" "$WORK_DIR/target_tables" > "$WORK_DIR/tables.diff"; then
  log "TABLE LIST MISMATCH (source vs scratch):"
  cat "$WORK_DIR/tables.diff" >&2
  die "restore verification failed"
fi
TABLE_COUNT=$(wc -l < "$WORK_DIR/source_tables" | tr -d ' ')
log "table list matches: $TABLE_COUNT public tables"

# Per-table row counts, computed dynamically so new migrations are covered
# without editing this script.
COUNTS_BUILDER="select string_agg(format('select %L as table_name, count(*)::bigint as rows from %I.%I', table_name, table_schema, table_name), ' union all ') \
from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE';"
COUNTS_SQL=$(psql_a --dbname "$SOURCE_URL" -c "$COUNTS_BUILDER")
[ -n "$COUNTS_SQL" ] || die "could not build the row-count query"

psql_a --dbname "$SOURCE_URL" -c "$COUNTS_SQL" | sort > "$WORK_DIR/source_counts"
psql_a --dbname "$TARGET_URL" -c "$COUNTS_SQL" | sort > "$WORK_DIR/target_counts"

if ! diff -u "$WORK_DIR/source_counts" "$WORK_DIR/target_counts" > "$WORK_DIR/counts.diff"; then
  log "ROW-COUNT MISMATCH (source vs scratch):"
  cat "$WORK_DIR/counts.diff" >&2
  die "restore verification failed"
fi
log "row counts match across all $TABLE_COUNT tables"

cat <<EOF
Restore verified: $DUMP_FILE -> database "$TARGET_DB".

Switchover is manual (by design): stop writes, then either rename databases
(on the same cluster) or repoint the application's DATABASE_URL. To remove the
scratch database after inspection:

  psql "<admin-url>" -c 'DROP DATABASE "$TARGET_DB" WITH (FORCE);'
EOF
