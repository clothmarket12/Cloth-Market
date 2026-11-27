-- migrate: non-transactional
-- 045_stock_movements_ledger_idx.sql
-- APIDB-018 (Phase 2 item 2.13): GET /stock-movements ledger read. Tenant-wide
-- ledger scans currently seq-scan the whole table; the existing
-- stock_movements_variant_idx (001) only serves variant-scoped queries.

CREATE INDEX CONCURRENTLY IF NOT EXISTS stock_movements_tenant_created_idx
  ON stock_movements (tenant_id, created_at DESC);
