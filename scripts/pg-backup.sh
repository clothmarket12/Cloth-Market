#!/usr/bin/env bash
# 6.27 (DEV-016): PostgreSQL logical backup with retention.
#
#   ./scripts/pg-backup.sh [--out-dir DIR]
#
# Reads DATABASE_URL from the environment, or from the repo-root .env when it
# is not exported. Writes a custom-format compressed dump to
# backups/clothmarket_<UTC timestamp>.dump, verifies it with pg_restore
# --list, then prunes old dumps (keep the last 7 daily + 4 weekly).
#
# Offsite copy is an OPT-IN hook: set S3_BACKUP_BUCKET (and optionally
# S3_BACKUP_REMOTE for rclone). It genuinely needs infra access, so the script
# never requires it. When S3_BACKUP_BUCKET is set but no uploader is
# installed, the run fails rather than silently leaving data local.
#
# Requires: pg_dump + pg_restore (PostgreSQL client tools) on PATH.
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

KEEP_DAILY=7
KEEP_WEEKLY=4
OUT_DIR="$ROOT_DIR/backups"

log() { printf '%s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

env_value() {
  # Prefer a real environment variable, then fall back to the repo-root .env
  # read without sourcing it (values may contain spaces/shell metacharacters).
  # Strips a trailing CR so CRLF checkouts work.
  local v
  v=$(printenv "$1" 2>/dev/null || true)
  if [ -n "$v" ]; then printf '%s' "$v"; return 0; fi
  [ -f "$ROOT_DIR/.env" ] || return 0
  sed -n "s/^$1=//p" "$ROOT_DIR/.env" | tail -n 1 | tr -d '\r'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --out-dir) OUT_DIR=${2:?--out-dir needs a value}; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL=$(env_value DATABASE_URL)
  export DATABASE_URL
fi

# The app role is deliberately least-privilege (RLS + no access to
# audit_pending), so a physical-complete dump needs a backup role. Precedence:
# PG_BACKUP_URL (dedicated backup role) -> PG_SUPER_URL -> DATABASE_URL.
BACKUP_URL=${PG_BACKUP_URL:-}
if [ -z "$BACKUP_URL" ]; then BACKUP_URL=$(env_value PG_SUPER_URL); fi
if [ -z "$BACKUP_URL" ]; then BACKUP_URL=${DATABASE_URL:-}; fi
[ -n "$BACKUP_URL" ] || die "no connection URL: set PG_BACKUP_URL, PG_SUPER_URL or DATABASE_URL"
case "$BACKUP_URL" in
  *%40*) : ;;
  *@*@*) log "WARNING: connection URL contains an unescaped '@' in the password; libpq will parse the host incorrectly. Percent-encode it as %40." ;;
esac
command -v pg_dump >/dev/null 2>&1 || die "pg_dump not found on PATH (install the PostgreSQL client tools)"

mkdir -p "$OUT_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DUMP_FILE="$OUT_DIR/clothmarket_${STAMP}.dump"

log "backing up to $DUMP_FILE"
# -Fc custom format (supports selective restore), -Z5 compression, --no-owner
# is NOT used here: the dump must preserve ownership/ACLs for a real restore.
if ! pg_dump --format=custom --compress=5 --file="$DUMP_FILE" --dbname="$BACKUP_URL"; then
  rm -f "$DUMP_FILE"
  die "pg_dump failed"
fi

[ -s "$DUMP_FILE" ] || die "dump file is empty: $DUMP_FILE"
pg_restore --list "$DUMP_FILE" >/dev/null || die "dump failed verification (pg_restore --list)"
SIZE=$(wc -c < "$DUMP_FILE" | tr -d ' ')
log "backup verified: $DUMP_FILE (${SIZE} bytes)"

# --- retention: last 7 daily + 4 weekly -------------------------------------
# Files sort lexicographically by UTC timestamp, which is chronological.
mapfile -t DUMPS < <(find "$OUT_DIR" -maxdepth 1 -type f -name 'clothmarket_*.dump' -print | sort -r)
KEPT_WEEKS=""
KEPT_WEEK_COUNT=0
idx=0
for f in "${DUMPS[@]}"; do
  idx=$((idx + 1))
  if [ "$idx" -le "$KEEP_DAILY" ]; then
    continue # keep the 7 newest as dailies
  fi
  base=$(basename "$f")
  ymd=$(printf '%s' "$base" | sed -E 's/^clothmarket_([0-9]{4})([0-9]{2})([0-9]{2})T.*/\1-\2-\3/')
  week=$(date -u -d "$ymd" +%G-W%V 2>/dev/null || printf 'unknown-%s' "$ymd")
  case " $KEPT_WEEKS " in
    *" $week "*)
      rm -f -- "$f"
      log "pruned (retention): $base"
      ;;
    *)
      KEPT_WEEK_COUNT=$((KEPT_WEEK_COUNT + 1))
      if [ "$KEPT_WEEK_COUNT" -gt "$KEEP_WEEKLY" ]; then
        # Older than the 4 most recent weekly buckets.
        rm -f -- "$f"
        log "pruned (retention): $base"
      else
        KEPT_WEEKS="$KEPT_WEEKS $week"
      fi
      ;;
  esac
done

# --- optional offsite copy --------------------------------------------------
if [ -n "${S3_BACKUP_BUCKET:-}" ]; then
  if command -v aws >/dev/null 2>&1; then
    log "uploading to s3://$S3_BACKUP_BUCKET/"
    aws s3 cp "$DUMP_FILE" "s3://$S3_BACKUP_BUCKET/" || die "aws s3 cp failed"
  elif command -v rclone >/dev/null 2>&1; then
    remote=${S3_BACKUP_REMOTE:-backups}
    log "uploading via rclone to $remote:$S3_BACKUP_BUCKET"
    rclone copy "$DUMP_FILE" "$remote:$S3_BACKUP_BUCKET" || die "rclone copy failed"
  else
    die "S3_BACKUP_BUCKET is set but neither aws nor rclone is installed"
  fi
fi

log "done"
