-- migrate: non-transactional
-- 054_phone_expression_indexes.sql
-- PERF-015 (Phase 4 item 4.12): /storefront/me and the address/profile patch
-- paths (both reuse mePayload) filter by
--   <col> = $2 OR normalize_pk_phone(<col>) = normalize_pk_phone($2),
-- which no index can serve: the IMMUTABLE function runs per row over the
-- tenant's rows. 053 aligned normalize_pk_phone with the shared normalizePhone
-- contract, so the expression is stable and indexable now. The service-side
-- predicate is simplified in the same commit to a single
-- normalize_pk_phone(<col>) = $2 (callers always pass an already normalized
-- phone and normalize is idempotent on its outputs, so the two predicates are
-- equivalent for every stored value).
--
-- NOTE (review follow-up): the loyalty_ledger half of the same hotspot is
-- closed by 056_loyalty_ledger_phone_idx.sql (DB-006, Phase 4 item 4.19),
-- which builds (tenant_id, customer_phone, created_at DESC) plus the
-- normalize_pk_phone(customer_phone) expression index used by
-- GET /storefront/me's loyalty balance lookup. The remaining same-pattern
-- hotspots outside this path (auth.service.ts user lookups, admin customer
-- orders, loyalty ledger listing, orders.addOrder write path) stay tracked
-- for a later performance item.
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_tenant_normphone_idx
  ON orders (tenant_id, (normalize_pk_phone(customer_snapshot->>'phone')));

CREATE INDEX CONCURRENTLY IF NOT EXISTS customers_tenant_normphone_idx
  ON customers (tenant_id, (normalize_pk_phone(phone)));

CREATE INDEX CONCURRENTLY IF NOT EXISTS return_requests_tenant_normphone_idx
  ON return_requests (tenant_id, (normalize_pk_phone(customer_phone)));
