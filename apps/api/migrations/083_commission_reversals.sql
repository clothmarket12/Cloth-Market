-- SYS3-FIN-001: commission reversal ledger (BR-16 — refunds reduce commission).
-- order.commission_paisa is written once at delivery; until now a later refund
-- never reduced it, so a fully-refunded order still showed 100% commission and
-- the immutable monthly statement locked the wrong number. reverseCommission
-- lowers commission_paisa in place and records a durable negative adjustment
-- here so the reduction is auditable after the statement locks.
--
-- Tenant-scoped: FORCE RLS + app.tenant_id policy, exactly like
-- checkout_idempotency / order_item_returns (migration 012). The inline CHECK
-- is a CREATE TABLE column constraint (not ADD CONSTRAINT ... CHECK), so it
-- does not trip the expand/contract discipline.
CREATE TABLE IF NOT EXISTS commission_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  order_id uuid NOT NULL,
  amount_paisa integer NOT NULL CHECK (amount_paisa > 0),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE commission_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission_reversals FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS commission_reversals_tenant_scope ON commission_reversals;
CREATE POLICY commission_reversals_tenant_scope ON commission_reversals
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON commission_reversals TO clothmarket;
