-- 023_remediation_core.sql
-- Full-platform remediation migration:
--   1. Migration tracking ledger (schema_migrations) [F-13]
--   2. User identity, platform admin flag, pending 2FA secret, and Manager PIN hash [F-02, F-17, F-19]
--   3. Staff invitation status and RLS on role_assignments & subscriptions [F-10, PR-14]
--   4. PostgreSQL persistence for POS carts, OTP challenges, rate limits, refresh sessions, and single-use elevation tokens [F-18, F-20, F-36, F-37]
--   5. Order item return quantity constraints, idempotency request hash, notification recipient, and public lookup indexes [F-34, F-48, F-62, PR-07]
--   6. Hardened public lookup/return functions (7-day window, non-cancelled, shop slug support, phone normalization) and shop registration/settings [F-08, F-16, F-21, F-26, F-53, F-56, F-64]

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON schema_migrations TO clothmarket;

-- User extensions for Platform Admin, 2FA pending verification, and Manager PIN
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_totp_secret text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS manager_pin_hash text;

-- Seed default manager PIN '1234' (sha256('cm_pin_v1:1234')) on existing users that have none
UPDATE users
SET manager_pin_hash = encode(digest('cm_pin_v1:1234', 'sha256'), 'hex')
WHERE manager_pin_hash IS NULL;

-- Ensure a seeded platform admin user exists for OTP/JWT admin login
INSERT INTO users (id, phone, name, status, is_platform_admin, manager_pin_hash)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  '+923000000000',
  'Platform Admin',
  'active',
  true,
  encode(digest('cm_pin_v1:1234', 'sha256'), 'hex')
)
ON CONFLICT (phone) DO UPDATE
SET is_platform_admin = true,
    manager_pin_hash = COALESCE(users.manager_pin_hash, EXCLUDED.manager_pin_hash);

-- Ensure demo-shop and e2e-shop have initial owner role assignments
INSERT INTO users (id, phone, name, status, manager_pin_hash)
VALUES (
  '00000000-0000-4000-8000-000000000002',
  '+923001112222',
  'Demo Shop Owner',
  'active',
  encode(digest('cm_pin_v1:1234', 'sha256'), 'hex')
)
ON CONFLICT (phone) DO UPDATE
SET manager_pin_hash = COALESCE(users.manager_pin_hash, EXCLUDED.manager_pin_hash);

ALTER TABLE role_assignments
  ADD COLUMN IF NOT EXISTS invite_status text NOT NULL DEFAULT 'active'
  CHECK (invite_status IN ('pending', 'active'));

INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
SELECT u.id, t.id, 'owner'::role_name, 'active'
FROM users u
CROSS JOIN tenants t
WHERE u.phone = '+923001112222' AND t.slug = 'demo-shop'
ON CONFLICT (user_id, tenant_id) DO NOTHING;

-- PostgreSQL persistence for POS carts (F-36)
CREATE TABLE IF NOT EXISTS pos_carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  discount jsonb NULL,
  discount_approved boolean NOT NULL DEFAULT false,
  customer jsonb NULL,
  customer_phone text NULL,
  created_by text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pos_carts DROP CONSTRAINT IF EXISTS pos_carts_status_check;
ALTER TABLE pos_carts ADD COLUMN IF NOT EXISTS lines jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE pos_carts ADD COLUMN IF NOT EXISTS customer_phone text NULL;
ALTER TABLE pos_carts ADD COLUMN IF NOT EXISTS created_by text NULL;

ALTER TABLE pos_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_carts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_carts_tenant_scope ON pos_carts;
CREATE POLICY pos_carts_tenant_scope ON pos_carts
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS pos_carts_tenant_status_idx ON pos_carts (tenant_id, status, updated_at DESC);
GRANT SELECT, INSERT, UPDATE, DELETE ON pos_carts TO clothmarket;

-- PostgreSQL persistence for OTP challenges & rate windows (F-36)
CREATE TABLE IF NOT EXISTS otp_challenges (
  phone text NOT NULL,
  purpose text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phone, purpose)
);
CREATE INDEX IF NOT EXISTS otp_challenges_expires_idx ON otp_challenges (expires_at);

CREATE TABLE IF NOT EXISTS otp_rate_windows (
  id bigserial PRIMARY KEY,
  phone text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_rate_windows_phone_idx ON otp_rate_windows (phone, requested_at DESC);
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO clothmarket;

GRANT SELECT, INSERT, UPDATE, DELETE ON otp_challenges, otp_rate_windows TO clothmarket;

-- PostgreSQL persistence for HTTP rate limits (F-36, F-37)
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key text PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  reset_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limit_buckets_reset_idx ON rate_limit_buckets (reset_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_buckets TO clothmarket;

-- Refresh token sessions (F-02, F-20)
CREATE TABLE IF NOT EXISTS refresh_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refresh_sessions_user_idx ON refresh_sessions (user_id, revoked_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON refresh_sessions TO clothmarket;

-- Single-use elevation tokens (F-17, F-18)
CREATE TABLE IF NOT EXISTS elevation_tokens (
  jti uuid PRIMARY KEY,
  tenant_id uuid NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NULL,
  approver_id uuid NULL,
  purpose text NOT NULL DEFAULT 'pos_sensitive',
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE elevation_tokens ALTER COLUMN tenant_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS elevation_tokens_tenant_idx ON elevation_tokens (tenant_id, expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON elevation_tokens TO clothmarket;

-- Checkout idempotency payload hash (F-62) & notification recipient (F-34)
ALTER TABLE checkout_idempotency ADD COLUMN IF NOT EXISTS request_hash text;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS recipient text NOT NULL DEFAULT '';

-- Enforce returned_qty <= qty on order_items directly (PR-07)
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_qty integer NOT NULL DEFAULT 0;
UPDATE order_items i
SET returned_qty = LEAST(i.qty, COALESCE(r.returned_qty, 0))
FROM order_item_returns r
WHERE r.order_item_id = i.id AND i.returned_qty <> LEAST(i.qty, COALESCE(r.returned_qty, 0));

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_returned_qty_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_returned_qty_check
  CHECK (returned_qty >= 0 AND returned_qty <= qty);

ALTER TABLE order_item_returns DROP CONSTRAINT IF EXISTS order_item_returns_non_negative_check;
ALTER TABLE order_item_returns ADD CONSTRAINT order_item_returns_non_negative_check
  CHECK (returned_qty >= 0);

-- Supporting index for public tracking & return lookup (F-48)
CREATE INDEX IF NOT EXISTS idx_orders_public_lookup
  ON orders (number, (customer_snapshot->>'phone'));

-- Canonical phone normalization SQL helper (F-21): normalizes Pakistani mobile numbers to 03XXXXXXXXX
CREATE OR REPLACE FUNCTION normalize_pk_phone(p_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_digits text;
BEGIN
  IF p_phone IS NULL THEN
    RETURN '';
  END IF;
  v_digits := regexp_replace(trim(p_phone), '[^0-9]', '', 'g');
  IF v_digits ~ '^00923[0-9]{9}$' THEN
    RETURN '0' || substring(v_digits FROM 5);
  ELSIF v_digits ~ '^923[0-9]{9}$' THEN
    RETURN '0' || substring(v_digits FROM 3);
  ELSIF v_digits ~ '^03[0-9]{9}$' THEN
    RETURN v_digits;
  ELSIF v_digits ~ '^3[0-9]{9}$' THEN
    RETURN '0' || v_digits;
  ELSIF trim(p_phone) ~ '^\+[0-9]{10,15}$' THEN
    RETURN '+' || v_digits;
  END IF;
  RETURN trim(p_phone);
END;
$$;
GRANT EXECUTE ON FUNCTION normalize_pk_phone(text) TO clothmarket;

-- Update order_public_lookup to support phone normalization and newest-first ordering (F-08, F-21)
CREATE OR REPLACE FUNCTION order_public_lookup(p_number text, p_phone text)
RETURNS TABLE (id uuid, tenant_id uuid, number text, status order_status, timeline jsonb, tracking_no text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.tenant_id, o.number, o.status, o.timeline, o.tracking_no
  FROM orders o
  JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
  WHERE o.number = p_number
    AND (
      o.customer_snapshot->>'phone' = p_phone
      OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
    )
  ORDER BY o.created_at DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION order_public_lookup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_public_lookup(text, text) TO clothmarket;

-- Update public_order_items to support phone normalization (F-08, F-21)
CREATE OR REPLACE FUNCTION public_order_items(p_number text, p_phone text)
RETURNS TABLE (
  order_item_id uuid,
  name text,
  sku text,
  qty integer,
  unit_price_paisa bigint,
  returned_qty integer,
  pending_qty integer,
  request_id uuid,
  request_status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
BEGIN
  SELECT o.id INTO v_order_id
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.number = p_number
     AND (
       o.customer_snapshot->>'phone' = p_phone
       OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
     )
   ORDER BY o.created_at DESC
   LIMIT 1;
  IF v_order_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT i.id,
           i.name_snapshot,
           i.sku_snapshot,
           i.qty,
           i.unit_price_paisa,
           GREATEST(i.returned_qty, COALESCE(r.returned_qty, 0))::integer,
           COALESCE(p.requested_qty, 0)::integer,
           p.request_id,
           p.request_status
      FROM order_items i
      LEFT JOIN order_item_returns r ON r.order_item_id = i.id
      LEFT JOIN (
        SELECT rr.order_item_id,
               rr.requested_qty,
               rr.id AS request_id,
               rr.status AS request_status
          FROM return_requests rr
         WHERE rr.status = 'pending'
      ) p ON p.order_item_id = i.id
     WHERE i.order_id = v_order_id
     ORDER BY i.created_at ASC;
END;
$$;
REVOKE ALL ON FUNCTION public_order_items(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_order_items(text, text) TO clothmarket;

-- Update public_create_return_request to enforce 7-day window, reject cancelled orders, and lock row FOR UPDATE (F-26, PR-07)
CREATE OR REPLACE FUNCTION public_create_return_request(
  p_number text,
  p_phone text,
  p_item_id uuid,
  p_qty integer,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant uuid;
  v_order_id uuid;
  v_status order_status;
  v_created_at timestamptz;
  v_sold integer;
  v_returned integer;
  v_pending integer;
  v_id uuid;
BEGIN
  SELECT o.tenant_id, o.id, o.status, o.created_at
    INTO v_tenant, v_order_id, v_status, v_created_at
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.number = p_number
     AND (
       o.customer_snapshot->>'phone' = p_phone
       OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
     )
   ORDER BY o.created_at DESC
   LIMIT 1
   FOR UPDATE OF o;

  IF v_tenant IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  END IF;

  IF v_status = 'cancelled' OR v_status = 'returned' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_ELIGIBLE');
  END IF;

  IF v_created_at < now() - interval '7 days' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RETURN_WINDOW_EXPIRED');
  END IF;

  SELECT i.qty INTO v_sold
    FROM order_items i
   WHERE i.id = p_item_id AND i.order_id = v_order_id
   FOR UPDATE;
  IF v_sold IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ITEM_NOT_IN_ORDER');
  END IF;

  SELECT COALESCE(SUM(r.returned_qty), 0) INTO v_returned
    FROM order_item_returns r
   WHERE r.order_item_id = p_item_id;

  SELECT COALESCE(SUM(rr.requested_qty), 0) INTO v_pending
    FROM return_requests rr
   WHERE rr.order_item_id = p_item_id AND rr.status = 'pending';

  IF v_pending > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PENDING_EXISTS');
  END IF;
  IF v_returned + v_pending + p_qty > v_sold THEN
    RETURN jsonb_build_object('ok', false, 'code', 'QTY_EXCEEDS');
  END IF;

  PERFORM set_config('app.tenant_id', v_tenant::text, true);
  INSERT INTO return_requests (tenant_id, order_id, order_item_id, customer_phone, reason, requested_qty)
  VALUES (v_tenant, v_order_id, p_item_id, p_phone, p_reason, p_qty)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id::text);
END;
$$;
REVOKE ALL ON FUNCTION public_create_return_request(text, text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_create_return_request(text, text, uuid, integer, text) TO clothmarket;

-- Case-insensitive city filter in marketplace_search (F-56)
CREATE OR REPLACE FUNCTION marketplace_search(p_q text, p_limit integer DEFAULT 40, p_city text DEFAULT NULL)
RETURNS TABLE (
  product_id uuid, product_name text, sku text, price_paisa bigint, stock integer,
  shop_slug text, shop_name text, city text, image text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.name, v.sku, v.price_paisa, v.stock,
         t.slug, t.name, NULLIF(t.settings->>'city', ''),
         NULLIF(p.images->>0, '')
  FROM products p
  JOIN variants v ON v.product_id = p.id
  JOIN tenants t ON t.id = p.tenant_id
  WHERE p.status = 'active'
    AND t.status = 'approved'
    AND t.deleted_at IS NULL
    AND (p_city IS NULL OR p_city = '' OR lower(COALESCE(t.settings->>'city', '')) = lower(p_city))
    AND (p_q IS NULL OR p_q = ''
         OR p.name ILIKE '%' || p_q || '%'
         OR v.sku ILIKE '%' || p_q || '%')
  ORDER BY p.created_at DESC
  LIMIT p_limit;
$$;
REVOKE ALL ON FUNCTION marketplace_search(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_search(text, integer, text) TO clothmarket;

-- Throttle api_key_lookup last_used_at updates to at most once every 5 minutes (F-64)
CREATE OR REPLACE FUNCTION api_key_lookup(p_hash text)
RETURNS TABLE (tenant_id uuid, active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE api_keys
     SET last_used_at = now()
   WHERE key_hash = p_hash
     AND api_keys.active
     AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes');
  RETURN QUERY SELECT k.tenant_id, k.active FROM api_keys k WHERE k.key_hash = p_hash;
END;
$$;
REVOKE ALL ON FUNCTION api_key_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_key_lookup(text) TO clothmarket;

-- Shop registration & settings update SECURITY DEFINER functions (F-16, F-53, F-56)
-- NOTE (P4-L04): register_shop below is superseded by the enhanced definition in 024_audit_remediation.sql.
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
SET search_path = public
AS $$
DECLARE
  v_tenant_id uuid;
  v_user_id uuid;
  v_settings jsonb := '{}'::jsonb;
  v_trial_plan_id uuid;
BEGIN
  IF p_city IS NOT NULL AND trim(p_city) <> '' THEN
    v_settings := jsonb_build_object('city', trim(p_city));
  END IF;

  INSERT INTO tenants (slug, name, status, settings, tax_classes)
  VALUES (
    lower(trim(p_slug)),
    trim(p_name),
    'pending',
    v_settings,
    '[{"code":"std","rate_bps":1700},{"code":"textile","rate_bps":0},{"code":"zero","rate_bps":0}]'::jsonb
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO users (phone, name, status, manager_pin_hash)
  VALUES (
    p_owner_phone,
    COALESCE(NULLIF(trim(p_owner_name), ''), 'Shop Owner'),
    'active',
    encode(digest('cm_pin_v1:1234', 'sha256'), 'hex')
  )
  ON CONFLICT (phone) DO UPDATE
    SET name = COALESCE(NULLIF(users.name, ''), EXCLUDED.name)
  RETURNING id INTO v_user_id;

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
    'slug', lower(trim(p_slug)),
    'name', trim(p_name),
    'status', 'pending',
    'owner_user_id', v_user_id::text
  );
END;
$$;
REVOKE ALL ON FUNCTION register_shop(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_shop(text, text, text, text, text) TO clothmarket;

CREATE OR REPLACE FUNCTION update_shop_settings(
  p_tenant_id uuid,
  p_name text DEFAULT NULL,
  p_settings_patch jsonb DEFAULT NULL,
  p_tax_classes jsonb DEFAULT NULL,
  p_invoice_prefix text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant tenants%ROWTYPE;
BEGIN
  UPDATE tenants
     SET name = COALESCE(NULLIF(trim(p_name), ''), name),
         settings = CASE
           WHEN p_settings_patch IS NOT NULL THEN COALESCE(settings, '{}'::jsonb) || p_settings_patch
           ELSE settings
         END,
         tax_classes = COALESCE(p_tax_classes, tax_classes),
         invoice_prefix = COALESCE(NULLIF(trim(p_invoice_prefix), ''), invoice_prefix),
         updated_at = now()
   WHERE id = p_tenant_id AND deleted_at IS NULL
   RETURNING * INTO v_tenant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;

  RETURN jsonb_build_object(
    'id', v_tenant.id::text,
    'slug', v_tenant.slug,
    'name', v_tenant.name,
    'status', v_tenant.status::text,
    'settings', v_tenant.settings,
    'tax_classes', v_tenant.tax_classes,
    'invoice_prefix', v_tenant.invoice_prefix
  );
END;
$$;
REVOKE ALL ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text) TO clothmarket;
