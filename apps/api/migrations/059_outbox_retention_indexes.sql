-- migrate: non-transactional
-- 059_outbox_retention_indexes.sql
-- DB-019 (Phase 4 item 4.21): indexes for the outbox ops queries and the
-- retention pruners (058).
CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_events_created_at_idx
  ON outbox_events (created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_events_terminal_prune_idx
  ON outbox_events (updated_at)
  WHERE status IN ('done', 'failed');

CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_created_at_idx
  ON audit_log (created_at);

-- Deliberate redundancy note: audit_log_created_at_idx overlaps the leading
-- columns of audit_log_tenant_created_idx (tenant_id, created_at DESC) from
-- 001, but the global admin listing's ORDER BY created_at DESC cannot use the
-- tenant-first composite, so both are needed — do not deduplicate.
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_read_prune_idx
  ON notifications (created_at)
  WHERE read_at IS NOT NULL;
