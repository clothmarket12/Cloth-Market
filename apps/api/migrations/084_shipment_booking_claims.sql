-- SYS3-API-003: per-order booking claim so concurrent fulfills cannot both
-- reach the external courier gateway. The claim is acquired via an atomic
-- INSERT ... ON CONFLICT (order_id) DO NOTHING RETURNING order_id BEFORE the
-- network call, and released (DELETE) once the shipment row is persisted or
-- the transition fails. Rows are transient; stale claims older than 15 minutes
-- are pruned opportunistically on the next claim for that order.
--
-- Tenant-scoped: FORCE RLS + app.tenant_id policy (same pattern as
-- checkout_idempotency, migration 012). order_id is a globally-unique UUID, so
-- the primary key needs no tenant prefix.
CREATE TABLE IF NOT EXISTS shipment_booking_claims (
  order_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  claimed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE shipment_booking_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_booking_claims FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS shipment_booking_claims_tenant_scope ON shipment_booking_claims;
CREATE POLICY shipment_booking_claims_tenant_scope ON shipment_booking_claims
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON shipment_booking_claims TO clothmarket;
