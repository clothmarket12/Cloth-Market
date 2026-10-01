-- Shipping zones + pickup codes (FR-SHP-001/004).
CREATE TABLE shipping_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  city text NOT NULL,
  areas jsonb NOT NULL DEFAULT '[]',
  charge_paisa bigint NOT NULL DEFAULT 0,
  free_above_paisa bigint,
  delivery_days integer NOT NULL DEFAULT 3,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, city)
);

ALTER TABLE shipping_zones ENABLE ROW LEVEL SECURITY;
CREATE POLICY shipping_zones_tenant_scope ON shipping_zones
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE shipments ADD COLUMN pickup_code text;

GRANT ALL ON TABLE shipping_zones TO clothmarket;

-- Dev seed: one demo zone
INSERT INTO shipping_zones (id, tenant_id, city, areas, charge_paisa, free_above_paisa, delivery_days)
VALUES ('60000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Lahore', '["Gulberg","DHA","Johar Town"]', 20000, 500000, 2)
ON CONFLICT DO NOTHING;
