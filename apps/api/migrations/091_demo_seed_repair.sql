-- 091: repair the demo tenant's seeded children after a local wipe/restore.
--
-- Migrations 003/007/023/049 seed demo-shop's catalog, shipping zone,
-- courier catalog and owner role idempotently, but the 2026-12-03 manual
-- restore that drifted the tenant id (repaired by 090) also re-created the
-- tenant WITHOUT those child rows. The e2e suite and the storefront demo
-- shop depend on them:
--   * 003: products/variants/barcodes — M-08 EAN-13 barcode search,
--   * 007: the Lahore shipping zone,
--   * 023: the demo owner role assignment,
--   * 049: the courier catalog the shp-03 check asserts (tcs enabled,
--     leopard disabled).
-- Every statement below is a copy of the original seed (all idempotent), so
-- this migration is a no-op on fresh CI databases (the original seeds ran)
-- and on any database whose demo data is intact.
--
-- The canonical tenant row itself is guaranteed by 003 (fresh DBs) or 090
-- (drifted DBs), so the FK targets below always exist.

INSERT INTO products (id, tenant_id, name, description, brand, tax_class, status)
VALUES ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'Embroidered Kameez', 'Premium embroidered lawn kameez.', 'Kashmir', 'textile', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (id, tenant_id, name, description, tax_class, status)
VALUES ('22222222-2222-4222-8222-222222222223', '11111111-1111-4111-8111-111111111111', 'Cotton Shalwar', 'Comfortable everyday cotton shalwar.', 'textile', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO variants (id, product_id, tenant_id, sku, size, color, price_paisa, stock, low_stock_threshold)
VALUES
  ('33333333-3333-4333-8333-333333333331', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'KAM-M-RED', 'M', 'Red', 250000, 12, 3),
  ('33333333-3333-4333-8333-333333333332', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'KAM-L-RED', 'L', 'Red', 250000, 5, 3),
  ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'KAM-M-BLUE', 'M', 'Blue', 260000, 0, 3),
  ('33333333-3333-4333-8333-333333333334', '22222222-2222-4222-8222-222222222223', '11111111-1111-4111-8111-111111111111', 'SHL-M-WHT', 'M', 'White', 120000, 20, 5)
ON CONFLICT (tenant_id, upper(sku)) DO NOTHING;

INSERT INTO barcodes (id, tenant_id, variant_id, code, type)
VALUES
  ('44444444-4444-4444-8444-444444444441', '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333331', 'KAM-M-RED', 'Code128'),
  ('44444444-4444-4444-8444-444444444442', '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333332', 'KAM-L-RED', 'Code128'),
  ('44444444-4444-4444-8444-444444444443', '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'KAM-M-BLUE', 'Code128'),
  ('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333334', '8964001234567', 'EAN13')
ON CONFLICT DO NOTHING;

INSERT INTO shipping_zones (id, tenant_id, city, areas, charge_paisa, free_above_paisa, delivery_days)
VALUES ('60000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Lahore', '["Gulberg","DHA","Johar Town"]', 20000, 500000, 2)
ON CONFLICT DO NOTHING;

INSERT INTO courier_providers (tenant_id, code, name, enabled)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'tcs', 'TCS', true),
  ('11111111-1111-4111-8111-111111111111', 'leopard', 'Leopard Courier', false),
  ('11111111-1111-4111-8111-111111111111', 'blueex', 'BlueEx', false)
ON CONFLICT DO NOTHING;

INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
SELECT u.id, t.id, 'owner'::role_name, 'active'
FROM users u
CROSS JOIN tenants t
WHERE u.phone = '+923001112222' AND t.slug = 'demo-shop'
ON CONFLICT (user_id, tenant_id) DO NOTHING;
