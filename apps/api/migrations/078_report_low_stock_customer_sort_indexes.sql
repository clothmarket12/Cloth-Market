-- migrate: non-transactional
-- 078_report_low_stock_customer_sort_indexes.sql
-- SYS-PERF-005 + SYS-PERF-006 (system audit, read-only performance):
--   * variants: countLowStock/listLowStock filter on the cross-column predicate
--     `low_stock_threshold > 0 AND stock <= low_stock_threshold`, which no
--     existing btree could serve (variant indexes cover sku/id/product_id only),
--     so every /reports/kpis call scanned all of the tenant's variant rows. A
--     partial index with that exact predicate lets the planner walk only the
--     rows that can possibly match, keeping the KPI path index-backed as the
--     catalog grows.
--   * customers: listCustomers orders by total_spent_paisa DESC filtered by
--     tenant_id; there was no supporting index, so every page fetch sorted the
--     whole tenant customer set (in memory until work_mem, then on disk). The
--     trailing id keeps the pagination tiebreaker deterministic.
-- CONCURRENTLY keeps both builds from blocking writes (DB-012): the header
-- marker runs each statement in autocommit, and IF NOT EXISTS makes a retry
-- idempotent.

CREATE INDEX CONCURRENTLY IF NOT EXISTS variants_low_stock_partial_idx
  ON variants (tenant_id, stock)
  WHERE low_stock_threshold > 0 AND stock <= low_stock_threshold;

CREATE INDEX CONCURRENTLY IF NOT EXISTS customers_tenant_total_spent_idx
  ON customers (tenant_id, total_spent_paisa DESC, id);
