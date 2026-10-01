-- 012_checkout_idempotency.sql
-- P0 fixes:
--   1. Persistent checkout idempotency (NFR-013): POS and storefront checkouts
--      claim a key inside the checkout transaction; replays return the stored
--      response instead of creating a second order.
--   2. Return bounding (BR-05): order_item_returns tracks how much of each
--      order line has already been returned so refunds cannot exceed the sale.
-- Safe to run as the application role: both tables are created here and
-- FORCE ROW LEVEL SECURITY keeps them tenant-scoped even though the
-- creating role owns them.

CREATE TABLE IF NOT EXISTS checkout_idempotency (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  key text NOT NULL,
  order_number text,
  response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (tenant_id, key)
);

ALTER TABLE checkout_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_idempotency FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_idempotency_tenant_scope ON checkout_idempotency;
CREATE POLICY checkout_idempotency_tenant_scope ON checkout_idempotency
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS checkout_idempotency_created_idx
  ON checkout_idempotency (created_at);

CREATE TABLE IF NOT EXISTS order_item_returns (
  order_item_id uuid PRIMARY KEY REFERENCES order_items(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  returned_qty integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE order_item_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_item_returns FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_item_returns_tenant_scope ON order_item_returns;
CREATE POLICY order_item_returns_tenant_scope ON order_item_returns
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
