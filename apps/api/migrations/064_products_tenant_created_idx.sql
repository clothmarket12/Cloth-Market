-- migrate: non-transactional
-- 064_products_tenant_created_idx.sql
-- PERF-021 (Phase 4 item 4.15): product list pages ORDER BY created_at DESC
-- with no supporting index, while sibling tables carry (tenant_id,
-- created_at DESC): orders 001:335, invoices 001:338, notifications 001:341,
-- audit_log 001:342, stock_movements 045. The trailing id keeps the
-- pagination tiebreaker deterministic and lets the index serve the sort
-- end-to-end. Tenant-owned table, no superuser needed; 013+ prefix runs via
-- migrate:super per scripts/migrate.ts.
--
-- PERF-021 review fix: barcodes gains (tenant_id, variant_id, is_active
-- DESC, created_at ASC) — serves the slimmed listProducts batch lookup
-- (DISTINCT ON (variant_id) ORDER BY variant_id, is_active DESC,
-- created_at ASC) and backs the barcodes.variant_id FK's ON DELETE CASCADE
-- lookups, which had no index at all.

CREATE INDEX CONCURRENTLY IF NOT EXISTS products_tenant_created_idx
  ON products (tenant_id, created_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS barcodes_tenant_variant_idx
  ON barcodes (tenant_id, variant_id, is_active DESC, created_at ASC);
