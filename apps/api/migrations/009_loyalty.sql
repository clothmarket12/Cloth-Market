-- Loyalty ledger (FR-CRM-005): earn on paid orders, redeem at checkout.
CREATE TABLE loyalty_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  customer_phone text NOT NULL,
  delta integer NOT NULL,
  reason text NOT NULL,
  ref_id uuid,
  balance_after integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE loyalty_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY loyalty_ledger_tenant_scope ON loyalty_ledger
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT ALL ON TABLE loyalty_ledger TO clothmarket;
