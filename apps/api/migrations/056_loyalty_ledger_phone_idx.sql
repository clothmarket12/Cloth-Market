-- migrate: non-transactional
-- 056_loyalty_ledger_phone_idx.sql
-- DB-006 (Phase 4 item 4.19): loyalty_ledger (009) shipped with no indexes and
-- the checkout-path predicates OR a normalize_pk_phone(customer_phone)
-- expression no btree serves, so balance/post/clawback/history seq-scan the
-- whole append-only ledger on every earn/redeem. Two indexes close it:
--   * (tenant_id, customer_phone, created_at DESC) serves the direct
--     customer_phone = $2/$3 branches, the sweepExpired UPDATE/CTE and
--     tenant-scoped reads;
--   * (tenant_id, normalize_pk_phone(customer_phone)) serves the normalized
--     branch; the planner BitmapOrs the two scans, covering all three OR
--     terms of the balance/post/clawback/history predicate.
-- The customer-merge path (typeorm-customer.repository.ts merge queries over
-- loyalty_ledger) runs the same OR-normalize predicate and is served by the
-- same pair.
-- normalize_pk_phone is IMMUTABLE (053), so the expression index is legal.
-- NOTE: any future CREATE OR REPLACE of normalize_pk_phone that changes its
-- behavior must be followed by
-- REINDEX INDEX loyalty_ledger_tenant_norm_phone_idx.
CREATE INDEX CONCURRENTLY IF NOT EXISTS loyalty_ledger_tenant_phone_created_idx
  ON loyalty_ledger (tenant_id, customer_phone, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS loyalty_ledger_tenant_norm_phone_idx
  ON loyalty_ledger (tenant_id, (normalize_pk_phone(customer_phone)));
