-- 024_audit_remediation.sql
-- Second-pass Full Platform Technical Audit remediation:
--   1. FORCE ROW LEVEL SECURITY across all 17 tenant tables + RLS on role_assignments, subscriptions, tenant_sequences [H-01]
--   2. Default role on refresh_sessions [H-11]
--   3. Foreign key ON DELETE CASCADE / SET NULL hardening [M-19]
--   4. Hardened register_shop (normalized phone, slug regex validation, both id & tenant_id returned) [C-01, H-09]
--   5. Outbox manual retry SECURITY DEFINER helper (outbox_retry) [M-14]
--   6. Hardened admin_set_shop_status JSONB guard & search_path [PR-08, L-06]

-- 1. FORCE ROW LEVEL SECURITY on all 17 existing RLS tables (H-01)
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
ALTER TABLE variants FORCE ROW LEVEL SECURITY;
ALTER TABLE barcodes FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
ALTER TABLE shipments FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE shipping_zones FORCE ROW LEVEL SECURITY;
ALTER TABLE loyalty_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

-- Enable & force RLS on tenant_sequences, role_assignments, and subscriptions (H-01)
-- Allows unscoped system/auth/admin queries when app.tenant_id is not set, while strictly
-- isolating tenant-scoped queries when app.tenant_id is set.
ALTER TABLE tenant_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_sequences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_sequences_scope ON tenant_sequences;
CREATE POLICY tenant_sequences_scope ON tenant_sequences
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE role_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS role_assignments_scope ON role_assignments;
CREATE POLICY role_assignments_scope ON role_assignments
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS subscriptions_scope ON subscriptions;
CREATE POLICY subscriptions_scope ON subscriptions
  FOR ALL
  USING (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- 2. Default role on refresh_sessions so INSERT without role never fails (H-11)
ALTER TABLE refresh_sessions ALTER COLUMN role SET DEFAULT 'customer';

-- 3. Foreign key ON DELETE CASCADE / SET NULL hardening (M-19)
ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_order_id_fkey;
ALTER TABLE return_requests
  ADD CONSTRAINT return_requests_order_id_fkey
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE;

ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_order_item_id_fkey;
ALTER TABLE return_requests
  ADD CONSTRAINT return_requests_order_item_id_fkey
  FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE;

ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_resolved_by_fkey;
ALTER TABLE return_requests
  ADD CONSTRAINT return_requests_resolved_by_fkey
  FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE categories DROP CONSTRAINT IF EXISTS categories_parent_id_fkey;
ALTER TABLE categories
  ADD CONSTRAINT categories_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL;

-- 4. Hardened register_shop (C-01, H-09, L-06)
CREATE OR REPLACE FUNCTION register_shop(
  p_slug text,
  p_name text,
  p_owner_phone text,
  p_owner_name text,
  p_city text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_slug text := lower(trim(COALESCE(p_slug, '')));
  v_phone text := normalize_pk_phone(p_owner_phone);
  v_tenant_id uuid;
  v_user_id uuid;
  v_settings jsonb := '{}'::jsonb;
  v_trial_plan_id uuid;
BEGIN
  IF v_slug !~ '^[a-z0-9-]{3,30}$' THEN
    RAISE EXCEPTION 'INVALID_SLUG';
  END IF;
  IF v_phone = '' THEN
    RAISE EXCEPTION 'INVALID_PHONE';
  END IF;

  IF p_city IS NOT NULL AND trim(p_city) <> '' THEN
    v_settings := jsonb_build_object('city', trim(p_city));
  END IF;

  INSERT INTO tenants (slug, name, status, settings, tax_classes)
  VALUES (
    v_slug,
    trim(p_name),
    'pending',
    v_settings,
    '[{"code":"std","rate_bps":1700},{"code":"textile","rate_bps":0},{"code":"zero","rate_bps":0}]'::jsonb
  )
  RETURNING id INTO v_tenant_id;

  SELECT id INTO v_user_id
    FROM users
   WHERE phone = v_phone OR normalize_pk_phone(phone) = v_phone
   ORDER BY created_at ASC
   LIMIT 1;

  IF v_user_id IS NULL THEN
    INSERT INTO users (phone, name, status, manager_pin_hash)
    VALUES (
      v_phone,
      COALESCE(NULLIF(trim(p_owner_name), ''), 'Shop Owner'),
      'active',
      encode(digest('cm_pin_v1:1234', 'sha256'), 'hex')
    )
    ON CONFLICT (phone) DO UPDATE
      SET name = COALESCE(NULLIF(users.name, ''), EXCLUDED.name)
    RETURNING id INTO v_user_id;
  END IF;

  INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
  VALUES (v_user_id, v_tenant_id, 'owner', 'active')
  ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = 'owner', invite_status = 'active';

  SELECT id INTO v_trial_plan_id FROM plans WHERE name = 'Free Trial' LIMIT 1;
  IF v_trial_plan_id IS NOT NULL THEN
    INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
    VALUES (v_tenant_id, v_trial_plan_id, 'monthly', 'trial', now() + interval '14 days')
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'id', v_tenant_id::text,
    'tenant_id', v_tenant_id::text,
    'slug', v_slug,
    'name', trim(p_name),
    'status', 'pending',
    'owner_user_id', v_user_id::text
  );
END;
$$;
REVOKE ALL ON FUNCTION register_shop(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_shop(text, text, text, text, text) TO clothmarket;

-- 5. Outbox manual retry SECURITY DEFINER helper (M-14)
CREATE OR REPLACE FUNCTION outbox_retry(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
     SET status = 'pending',
         attempts = 0,
         next_attempt_at = now(),
         locked_at = NULL,
         locked_by = NULL
   WHERE id = p_id;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION outbox_retry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_retry(uuid) TO clothmarket;

-- 6. Hardened admin_set_shop_status JSONB guard (PR-08, L-06)
CREATE OR REPLACE FUNCTION admin_set_shop_status(
  p_id uuid,
  p_status shop_status,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row tenants%ROWTYPE;
  v_base jsonb;
BEGIN
  SELECT * INTO v_row FROM tenants WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;

  v_base := CASE
    WHEN v_row.settings IS NOT NULL AND jsonb_typeof(v_row.settings) = 'object' THEN v_row.settings
    ELSE '{}'::jsonb
  END;

  UPDATE tenants
     SET status = p_status,
         settings = CASE
           WHEN p_status = 'suspended' AND p_reason IS NOT NULL AND length(trim(p_reason)) > 0
             THEN jsonb_set(v_base, '{suspended_reason}', to_jsonb(trim(p_reason)), true)
           ELSE v_base - 'suspended_reason'
         END,
         updated_at = now()
   WHERE id = p_id
   RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id::text,
    'slug', v_row.slug,
    'name', v_row.name,
    'city', NULLIF(v_row.settings->>'city', ''),
    'status', v_row.status::text,
    'suspended_reason', NULLIF(v_row.settings->>'suspended_reason', ''),
    'created_at', v_row.created_at::text
  );
END;
$$;
REVOKE ALL ON FUNCTION admin_set_shop_status(uuid, shop_status, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_set_shop_status(uuid, shop_status, text) TO clothmarket;
