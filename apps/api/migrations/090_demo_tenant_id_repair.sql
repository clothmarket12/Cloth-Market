-- 090: repair a locally restored demo tenant to its canonical id.
--
-- Migration 023 seeds the demo tenant with the FIXED id
-- 11111111-1111-4111-8111-111111111111 ('demo-shop' slug); the e2e suite and
-- several specs hardcode that id. A 2026-12-03 manual restore after a local
-- wipe re-inserted the row with a DIFFERENT uuid (ON CONFLICT on slug), which
-- broke every FK write keyed to the canonical id (SYS5-e2e: ensureTenants'
-- demo subscription INSERT raised subscriptions_tenant_id_fkey). All tenant
-- FKs are ON UPDATE NO ACTION, so neither a parent-first nor a child-first
-- UPDATE works alone; this migration uses the slug-swap remap instead:
--   old row -> 'demo-shop-repair-old' (frees the unique slug),
--   canonical row inserted (same name/status),
--   every tenant-scoped child repointed old -> canonical,
--   old row deleted.
-- Idempotent: a no-op when the slug row already carries the canonical id
-- (fresh CI databases never enter the bad state).
DO $$
DECLARE
  old_id uuid;
  old_name varchar;
  old_status shop_status;
  canon uuid := '11111111-1111-4111-8111-111111111111';
BEGIN
  SELECT id, name, status INTO old_id, old_name, old_status
    FROM tenants WHERE slug = 'demo-shop' AND id <> canon;
  IF old_id IS NULL THEN
    RETURN;
  END IF;

  -- Guard: no child row may already reference the canonical id (moving onto
  -- it would collide on natural keys such as (user_id, tenant_id)).
  IF EXISTS (
    SELECT 1 FROM subscriptions WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM role_assignments WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM categories WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM customers WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM products WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM variants WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM barcodes WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM stock_movements WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM orders WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM order_items WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM invoices WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM payments WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM shipments WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM notifications WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM tenant_sequences WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM shipping_zones WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM loyalty_ledger WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM api_keys WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM checkout_idempotency WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM order_item_returns WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM pos_carts WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM return_requests WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM refresh_sessions WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM elevation_tokens WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM reports WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM courier_providers WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM support_codes WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM commission_reversals WHERE tenant_id = canon
    UNION ALL SELECT 1 FROM shipment_booking_claims WHERE tenant_id = canon
  ) THEN
    RAISE EXCEPTION 'demo tenant repair aborted: rows already reference the canonical id %', canon;
  END IF;

  -- 1. Free the slug (children still point at old_id, which still exists).
  UPDATE tenants SET slug = 'demo-shop-repair-old' WHERE id = old_id;

  -- 2. Insert the canonical row (slug + id now both free).
  INSERT INTO tenants (id, slug, name, status)
  VALUES (canon, 'demo-shop', COALESCE(old_name, 'Demo Shop'), COALESCE(old_status, 'approved'));

  -- 3. Repoint every tenant-scoped child (canon now exists).
  UPDATE subscriptions            SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE role_assignments         SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE categories               SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE customers                SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE products                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE variants                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE barcodes                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE stock_movements          SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE orders                   SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE order_items              SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE invoices                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE payments                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE shipments                SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE notifications            SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE tenant_sequences         SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE shipping_zones           SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE loyalty_ledger           SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE api_keys                 SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE webhook_endpoints        SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE checkout_idempotency     SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE order_item_returns       SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE pos_carts                SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE return_requests          SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE refresh_sessions         SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE elevation_tokens         SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE reports                  SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE courier_providers        SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE support_codes            SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE commission_reversals     SET tenant_id = canon WHERE tenant_id = old_id;
  UPDATE shipment_booking_claims  SET tenant_id = canon WHERE tenant_id = old_id;

  -- 4. Drop the old row (nothing references it anymore).
  DELETE FROM tenants WHERE id = old_id;
END $$;
