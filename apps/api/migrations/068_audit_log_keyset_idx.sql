-- migrate: non-transactional
-- 068_audit_log_keyset_idx.sql
-- adm-15 (Phase 6 item 6.46): keyset pagination for the platform audit log.
-- The admin listing pages by (created_at DESC, id DESC); the tenant-first
-- composite from 001 (tenant_id, created_at DESC) and the single-column
-- audit_log_created_at_idx (059) cannot serve the id tiebreaker, so add the
-- global composite. CONCURRENTLY outside a transaction (059/064 precedent);
-- IF NOT EXISTS keeps it idempotent for the retry loop.
CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_created_id_idx
  ON audit_log (created_at DESC, id DESC);
