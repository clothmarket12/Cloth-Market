-- migrate: non-transactional
-- 073_webhook_checkout_tenant_indexes.sql
-- AUD-C1-014 / AUD-C1-015 (Cycle-1 LOW performance): two missing tenant
-- indexes on hot paths.
--   * webhook_endpoints (tenant_id): list() and the per-checkout dispatch()
--     enqueue query both filter by tenant_id, but the table shipped with only
--     its primary key.
--   * checkout_idempotency (tenant_id, created_at): tryClaimCheckout's 24h
--     opportunistic prune filters tenant_id AND created_at; the existing
--     created_at-only index forced a cross-tenant range scan per checkout.
-- CONCURRENTLY keeps both builds from blocking writes (DB-012): the header
-- marker makes the runner execute each statement in autocommit, and
-- IF NOT EXISTS makes a retry idempotent.
CREATE INDEX CONCURRENTLY IF NOT EXISTS webhook_endpoints_tenant_idx
  ON webhook_endpoints (tenant_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS checkout_idempotency_tenant_created_idx
  ON checkout_idempotency (tenant_id, created_at);
