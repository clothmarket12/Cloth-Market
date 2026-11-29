-- migrate: non-transactional
-- 067_stock_movements_ref_idx.sql
-- DB-009 (Phase 6 item 6.31): stock_movements.ref_type/ref_id gain real
-- writers (order/invoice/return_request/adjustment) with this phase, so add
-- the reverse-lookup index the ledger needs (find every movement for a given
-- order/invoice). Partial on ref_id IS NOT NULL so pre-change NULL rows are
-- excluded from the index.

CREATE INDEX CONCURRENTLY IF NOT EXISTS stock_movements_ref_idx
  ON stock_movements (ref_type, ref_id, created_at)
  WHERE ref_id IS NOT NULL;
