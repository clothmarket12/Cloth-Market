-- 049_courier_providers.sql
-- shp-03 (Phase 2 item 2.16): courier provider catalog with per-tenant
-- enablement, booking-reference persistence on shipments, and failure
-- surfacing. Expand-only: one new table plus three nullable columns on
-- shipments. The CHECK on the new (all-NULL) column is added NOT VALID and
-- enforced with VALIDATE CONSTRAINT in the same file (DB-012); the
-- validation scan is trivial because the column was just added.

CREATE TABLE courier_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  base_url text,
  tracking_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

ALTER TABLE courier_providers ENABLE ROW LEVEL SECURITY;
CREATE POLICY courier_providers_tenant_scope ON courier_providers
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Review fix: no DELETE endpoint exists — the app role gets the minimum
-- grant for the implemented surface (catalog read + upsert + patch).
GRANT SELECT, INSERT, UPDATE ON courier_providers TO clothmarket;

-- Booking references on shipments (label_url already exists from 001 but is
-- never written today — this is the persistence half of shp-03).
ALTER TABLE shipments ADD COLUMN gateway_booking_id text;
ALTER TABLE shipments ADD COLUMN booking_status text;
ALTER TABLE shipments ADD COLUMN booking_warning text;

ALTER TABLE shipments ADD CONSTRAINT shipments_booking_status_check
  CHECK (booking_status IS NULL OR booking_status IN ('booked', 'pending', 'failed'))
  NOT VALID;
ALTER TABLE shipments VALIDATE CONSTRAINT shipments_booking_status_check;

-- Dev seed for the demo tenant (same style as 007_shipping.sql): TCS enabled,
-- the other FR-SHP-005 providers disabled until the shop opts in.
INSERT INTO courier_providers (tenant_id, code, name, enabled)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'tcs', 'TCS', true),
  ('11111111-1111-4111-8111-111111111111', 'leopard', 'Leopard Courier', false),
  ('11111111-1111-4111-8111-111111111111', 'blueex', 'BlueEx', false)
ON CONFLICT DO NOTHING;
