-- 027_remediation_phase0_4.sql
-- Phases 0-4 PostgreSQL forward remediation migration:
--   1. F-001: PIN lockout columns, purge legacy '1234' PIN hashes, update register_shop to leave manager_pin_hash NULL
--   2. F-023: Tighten notifications & outbox_events RLS (remove tenant_id IS NULL) + narrow platform_* SECURITY DEFINER helpers
--   3. F-056: Backfill plans.commission_cap_paisa & add subscriptions.cancel_reason / cancelled_at
--   4. F-019, F-026, F-030, F-053, F-059, F-061, F-084, F-086, F-091: Columns, indexes, hardened public & admin SECURITY DEFINER functions

-- 1. F-001: Manager PIN lockout & purge default '1234' PIN hashes
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_failed_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;

UPDATE users
   SET manager_pin_hash = NULL,
       updated_at = now()
 WHERE manager_pin_hash = encode(digest('cm_pin_v1:1234', 'sha256'), 'hex');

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
    INSERT INTO users (phone, name, status)
    VALUES (
      v_phone,
      COALESCE(NULLIF(trim(p_owner_name), ''), 'Shop Owner'),
      'active'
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

-- 2. F-023: Tighten RLS on notifications & outbox_events + narrow platform_* SECURITY DEFINER helpers
DROP POLICY IF EXISTS notifications_tenant_scope ON notifications;
CREATE POLICY notifications_tenant_scope ON notifications
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS outbox_events_tenant_scope ON outbox_events;
CREATE POLICY outbox_events_tenant_scope ON outbox_events
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION platform_enqueue_outbox(p_kind text, p_payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_kind NOT IN ('notification', 'webhook') THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_KIND';
  END IF;
  INSERT INTO outbox_events (tenant_id, kind, payload, status, attempts, next_attempt_at)
  VALUES (NULL, p_kind, COALESCE(p_payload, '{}'::jsonb), 'pending', 0, now())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION platform_enqueue_outbox(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_enqueue_outbox(text, jsonb) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_create_notification(
  p_channel notification_channel,
  p_template text,
  p_recipient text,
  p_payload jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO notifications (tenant_id, channel, template, recipient, payload, status, error, sent_at)
  VALUES (
    NULL,
    p_channel,
    p_template,
    COALESCE(p_recipient, ''),
    COALESCE(p_payload, '{}'::jsonb),
    'queued',
    NULL,
    NULL
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION platform_create_notification(notification_channel, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_create_notification(notification_channel, text, text, jsonb) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_update_notification_status(
  p_id uuid,
  p_status notification_status,
  p_error text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE notifications
     SET status = p_status,
         error = p_error,
         sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END
   WHERE id = p_id
     AND tenant_id IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION platform_update_notification_status(uuid, notification_status, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_update_notification_status(uuid, notification_status, text) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_list_notifications(p_limit integer DEFAULT 100)
RETURNS SETOF notifications
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT *
    FROM notifications
   WHERE tenant_id IS NULL
   ORDER BY COALESCE(sent_at, created_at) DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
$$;
REVOKE ALL ON FUNCTION platform_list_notifications(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_notifications(integer) TO clothmarket;

-- 3. F-056: Backfill plans.commission_cap_paisa & add subscriptions cancel metadata
UPDATE plans
   SET commission_cap_paisa = 100000
 WHERE id = '10000000-0000-4000-8000-000000000001'
    OR name = 'Free Trial';

UPDATE plans
   SET commission_cap_paisa = 250000
 WHERE id = '10000000-0000-4000-8000-000000000002'
    OR name = 'Starter';

UPDATE plans
   SET commission_cap_paisa = 500000
 WHERE id = '10000000-0000-4000-8000-000000000003'
    OR name = 'Growth';

UPDATE plans
   SET commission_cap_paisa = NULL
 WHERE id = '10000000-0000-4000-8000-000000000004'
    OR name = 'Pro';

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- 4. Schema columns & indexes for F-019, F-026, F-030, F-053, F-059, F-084, F-091
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
UPDATE orders o
   SET delivered_at = COALESCE(
     (SELECT MAX(s.delivered_at) FROM shipments s WHERE s.order_id = o.id AND s.delivered_at IS NOT NULL),
     o.updated_at
   )
 WHERE o.status IN ('delivered', 'returned')
   AND o.delivered_at IS NULL;

ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS rejection_note text;
ALTER TABLE shipments ADD COLUMN IF NOT EXISTS pickup_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step bigint;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS scopes text[] NOT NULL DEFAULT ARRAY['products:read', 'orders:read']::text[];

CREATE INDEX IF NOT EXISTS elevation_tokens_expires_idx ON elevation_tokens (expires_at);

-- 5. Hardened SECURITY DEFINER functions (DROP old signatures first to avoid overload/return-type conflicts)

-- F-019, F-030, F-061: order_public_lookup with delivered_at + p_slug scoping + ambiguity guard
DROP FUNCTION IF EXISTS order_public_lookup(text, text);
DROP FUNCTION IF EXISTS order_public_lookup(text, text, text);
CREATE OR REPLACE FUNCTION order_public_lookup(
  p_number text,
  p_phone text,
  p_slug text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  number text,
  status order_status,
  timeline jsonb,
  tracking_no text,
  delivered_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH matched AS (
    SELECT o.id, o.tenant_id, o.number, o.status, o.timeline, o.tracking_no, o.delivered_at, o.created_at
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
     WHERE o.number = p_number
       AND NULLIF(trim(COALESCE(p_phone, '')), '') IS NOT NULL
       AND NULLIF(trim(COALESCE(o.customer_snapshot->>'phone', '')), '') IS NOT NULL
       AND (
         o.customer_snapshot->>'phone' = p_phone
         OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
       )
       AND (
         p_slug IS NULL
         OR trim(p_slug) = ''
         OR t.slug = lower(trim(p_slug))
       )
  )
  SELECT m.id, m.tenant_id, m.number, m.status, m.timeline, m.tracking_no, m.delivered_at
    FROM matched m
   WHERE (
     (p_slug IS NOT NULL AND trim(p_slug) <> '')
     OR (SELECT count(DISTINCT m2.tenant_id) FROM matched m2) = 1
   )
   ORDER BY m.created_at DESC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION order_public_lookup(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_public_lookup(text, text, text) TO clothmarket;

-- F-019, F-030: public_order_items exposes latest return status + rejection_note + p_slug scoping
DROP FUNCTION IF EXISTS public_order_items(text, text);
DROP FUNCTION IF EXISTS public_order_items(text, text, text);
CREATE OR REPLACE FUNCTION public_order_items(
  p_number text,
  p_phone text,
  p_slug text DEFAULT NULL
)
RETURNS TABLE (
  order_item_id uuid,
  name text,
  sku text,
  qty integer,
  unit_price_paisa bigint,
  returned_qty integer,
  pending_qty integer,
  request_id uuid,
  request_status text,
  rejection_note text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id uuid;
  v_tenant_count integer;
BEGIN
  IF p_slug IS NULL OR trim(p_slug) = '' THEN
    SELECT count(DISTINCT o.tenant_id)
      INTO v_tenant_count
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
     WHERE o.number = p_number
       AND NULLIF(trim(COALESCE(p_phone, '')), '') IS NOT NULL
       AND NULLIF(trim(COALESCE(o.customer_snapshot->>'phone', '')), '') IS NOT NULL
       AND (
         o.customer_snapshot->>'phone' = p_phone
         OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
       );
    IF v_tenant_count <> 1 THEN
      RETURN;
    END IF;
  END IF;

  SELECT o.id
    INTO v_order_id
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.number = p_number
     AND NULLIF(trim(COALESCE(p_phone, '')), '') IS NOT NULL
     AND NULLIF(trim(COALESCE(o.customer_snapshot->>'phone', '')), '') IS NOT NULL
     AND (
       o.customer_snapshot->>'phone' = p_phone
       OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
     )
     AND (
       p_slug IS NULL
       OR trim(p_slug) = ''
       OR t.slug = lower(trim(p_slug))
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
           COALESCE(lr.pending_qty, 0)::integer,
           lr.request_id,
           lr.request_status,
           lr.rejection_note
      FROM order_items i
      LEFT JOIN order_item_returns r ON r.order_item_id = i.id
      LEFT JOIN LATERAL (
        SELECT rr.id AS request_id,
               rr.status AS request_status,
               rr.rejection_note,
               CASE WHEN rr.status = 'pending' THEN rr.requested_qty ELSE 0 END AS pending_qty
          FROM return_requests rr
         WHERE rr.order_item_id = i.id
         ORDER BY (rr.status = 'pending') DESC, rr.created_at DESC
         LIMIT 1
      ) lr ON true
     WHERE i.order_id = v_order_id
     ORDER BY i.created_at ASC;
END;
$$;
REVOKE ALL ON FUNCTION public_order_items(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_order_items(text, text, text) TO clothmarket;

-- F-019, F-061: public_create_return_request (p_slug MUST be 6th trailing param with DEFAULT NULL)
DROP FUNCTION IF EXISTS public_create_return_request(text, text, uuid, integer, text);
DROP FUNCTION IF EXISTS public_create_return_request(text, text, uuid, integer, text, text);
CREATE OR REPLACE FUNCTION public_create_return_request(
  p_number text,
  p_phone text,
  p_item_id uuid,
  p_qty integer,
  p_reason text,
  p_slug text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant uuid;
  v_order_id uuid;
  v_status order_status;
  v_delivered_at timestamptz;
  v_updated_at timestamptz;
  v_match_tenants integer;
  v_sold integer;
  v_returned integer;
  v_pending integer;
  v_id uuid;
  v_norm_phone text;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_QTY');
  END IF;

  IF p_slug IS NULL OR trim(p_slug) = '' THEN
    SELECT count(DISTINCT o.tenant_id)
      INTO v_match_tenants
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
     WHERE o.number = p_number
       AND NULLIF(trim(COALESCE(p_phone, '')), '') IS NOT NULL
       AND NULLIF(trim(COALESCE(o.customer_snapshot->>'phone', '')), '') IS NOT NULL
       AND (
         o.customer_snapshot->>'phone' = p_phone
         OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
       );
    IF v_match_tenants > 1 THEN
      RETURN jsonb_build_object('ok', false, 'code', 'SLUG_REQUIRED');
    END IF;
  END IF;

  SELECT o.tenant_id, o.id, o.status, o.delivered_at, o.updated_at
    INTO v_tenant, v_order_id, v_status, v_delivered_at, v_updated_at
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.number = p_number
     AND NULLIF(trim(COALESCE(p_phone, '')), '') IS NOT NULL
     AND NULLIF(trim(COALESCE(o.customer_snapshot->>'phone', '')), '') IS NOT NULL
     AND (
       o.customer_snapshot->>'phone' = p_phone
       OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone(p_phone)
     )
     AND (
       p_slug IS NULL
       OR trim(p_slug) = ''
       OR t.slug = lower(trim(p_slug))
     )
   ORDER BY o.created_at DESC
   LIMIT 1
   FOR UPDATE OF o;

  IF v_tenant IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  END IF;

  IF v_status <> 'delivered' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_ELIGIBLE');
  END IF;

  IF COALESCE(v_delivered_at, v_updated_at) < now() - interval '7 days' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RETURN_WINDOW_EXPIRED');
  END IF;

  SELECT i.qty INTO v_sold
    FROM order_items i
   WHERE i.id = p_item_id AND i.order_id = v_order_id
   FOR UPDATE;
  IF v_sold IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ITEM_NOT_IN_ORDER');
  END IF;

  SELECT GREATEST(i.returned_qty, COALESCE(r.returned_qty, 0))
    INTO v_returned
    FROM order_items i
    LEFT JOIN order_item_returns r ON r.order_item_id = i.id
   WHERE i.id = p_item_id;

  SELECT COALESCE(SUM(rr.requested_qty), 0) INTO v_pending
    FROM return_requests rr
   WHERE rr.order_item_id = p_item_id AND rr.status = 'pending';

  IF v_pending > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PENDING_EXISTS');
  END IF;
  IF COALESCE(v_returned, 0) + v_pending + p_qty > v_sold THEN
    RETURN jsonb_build_object('ok', false, 'code', 'QTY_EXCEEDS');
  END IF;

  v_norm_phone := COALESCE(NULLIF(normalize_pk_phone(p_phone), ''), trim(p_phone));

  PERFORM set_config('app.tenant_id', v_tenant::text, true);
  INSERT INTO return_requests (tenant_id, order_id, order_item_id, customer_phone, reason, requested_qty)
  VALUES (v_tenant, v_order_id, p_item_id, v_norm_phone, p_reason, p_qty)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id::text);
END;
$$;
REVOKE ALL ON FUNCTION public_create_return_request(text, text, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_create_return_request(text, text, uuid, integer, text, text) TO clothmarket;

-- F-059: admin_set_shop_status with valid state-transition enforcement & restore support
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
  v_trimmed_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_next_settings jsonb;
BEGIN
  SELECT * INTO v_row FROM tenants WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;

  IF NOT (
    (v_row.status = 'pending' AND p_status IN ('approved', 'suspended', 'deleted'))
    OR (v_row.status = 'approved' AND p_status IN ('suspended', 'deleted'))
    OR (v_row.status = 'suspended' AND p_status IN ('approved', 'deleted'))
    OR (v_row.status = 'deleted' AND p_status = 'approved')
  ) THEN
    RAISE EXCEPTION 'INVALID_TRANSITION';
  END IF;

  v_base := CASE
    WHEN v_row.settings IS NOT NULL AND jsonb_typeof(v_row.settings) = 'object' THEN v_row.settings
    ELSE '{}'::jsonb
  END;

  v_next_settings := v_base;
  IF p_status = 'suspended' THEN
    v_next_settings := v_next_settings - 'deleted_reason';
    IF v_trimmed_reason IS NOT NULL THEN
      v_next_settings := jsonb_set(v_next_settings, '{suspended_reason}', to_jsonb(v_trimmed_reason), true);
    ELSE
      v_next_settings := v_next_settings - 'suspended_reason';
    END IF;
  ELSIF p_status = 'deleted' THEN
    v_next_settings := v_next_settings - 'suspended_reason';
    IF v_trimmed_reason IS NOT NULL THEN
      v_next_settings := jsonb_set(v_next_settings, '{deleted_reason}', to_jsonb(v_trimmed_reason), true);
    ELSE
      v_next_settings := v_next_settings - 'deleted_reason';
    END IF;
  ELSIF p_status = 'approved' THEN
    v_next_settings := v_next_settings - 'suspended_reason' - 'deleted_reason';
  END IF;

  UPDATE tenants
     SET status = p_status,
         deleted_at = CASE
           WHEN p_status = 'deleted' THEN COALESCE(deleted_at, now())
           WHEN p_status = 'approved' THEN NULL
           ELSE deleted_at
         END,
         settings = v_next_settings,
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
    'deleted_reason', NULLIF(v_row.settings->>'deleted_reason', ''),
    'deleted_at', v_row.deleted_at::text,
    'created_at', v_row.created_at::text
  );
END;
$$;
REVOKE ALL ON FUNCTION admin_set_shop_status(uuid, shop_status, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_set_shop_status(uuid, shop_status, text) TO clothmarket;

-- F-086: marketplace_search deduplicated per product with pagination
DROP FUNCTION IF EXISTS marketplace_search(text, integer, text);
DROP FUNCTION IF EXISTS marketplace_search(text, integer, text, integer);
CREATE OR REPLACE FUNCTION marketplace_search(
  p_q text,
  p_limit integer DEFAULT 40,
  p_city text DEFAULT NULL,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  product_id uuid,
  product_name text,
  sku text,
  price_paisa bigint,
  stock integer,
  shop_slug text,
  shop_name text,
  city text,
  image text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT sub.product_id,
         sub.product_name,
         sub.sku,
         sub.price_paisa,
         sub.stock,
         sub.shop_slug,
         sub.shop_name,
         sub.city,
         sub.image
    FROM (
      SELECT DISTINCT ON (p.id)
             p.id AS product_id,
             p.name AS product_name,
             v.sku,
             v.price_paisa,
             v.stock,
             t.slug AS shop_slug,
             t.name AS shop_name,
             NULLIF(t.settings->>'city', '') AS city,
             NULLIF(p.images->>0, '') AS image,
             p.created_at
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
       ORDER BY p.id, (v.stock > 0) DESC, v.price_paisa ASC, v.created_at ASC
    ) sub
   ORDER BY sub.created_at DESC, sub.product_id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100)
   OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;
REVOKE ALL ON FUNCTION marketplace_search(text, integer, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_search(text, integer, text, integer) TO clothmarket;

-- F-026: api_key_lookup returning scopes
DROP FUNCTION IF EXISTS api_key_lookup(text);
CREATE OR REPLACE FUNCTION api_key_lookup(p_hash text)
RETURNS TABLE (tenant_id uuid, active boolean, scopes text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE api_keys
     SET last_used_at = now()
   WHERE key_hash = p_hash
     AND api_keys.active
     AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes');
  RETURN QUERY
    SELECT k.tenant_id, k.active, k.scopes
      FROM api_keys k
     WHERE k.key_hash = p_hash;
END;
$$;
REVOKE ALL ON FUNCTION api_key_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_key_lookup(text) TO clothmarket;

-- F-091: prune expired auth tokens & challenges
CREATE OR REPLACE FUNCTION prune_expired_auth_tokens(p_grace interval DEFAULT interval '1 hour')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_otp integer := 0;
  v_elev integer := 0;
  v_refresh integer := 0;
  v_rate integer := 0;
BEGIN
  DELETE FROM otp_challenges
   WHERE expires_at < now() - p_grace;
  GET DIAGNOSTICS v_otp = ROW_COUNT;

  DELETE FROM elevation_tokens
   WHERE expires_at < now() - p_grace;
  GET DIAGNOSTICS v_elev = ROW_COUNT;

  DELETE FROM refresh_sessions
   WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')
      OR expires_at < now() - interval '7 days';
  GET DIAGNOSTICS v_refresh = ROW_COUNT;

  DELETE FROM otp_rate_windows
   WHERE requested_at < now() - interval '1 day';
  GET DIAGNOSTICS v_rate = ROW_COUNT;

  RETURN jsonb_build_object(
    'otp_challenges', v_otp,
    'elevation_tokens', v_elev,
    'refresh_sessions', v_refresh,
    'otp_rate_windows', v_rate
  );
END;
$$;
REVOKE ALL ON FUNCTION prune_expired_auth_tokens(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_expired_auth_tokens(interval) TO clothmarket;
