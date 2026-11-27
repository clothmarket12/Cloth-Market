-- 041_return_by_token.sql
-- cms-002 (Phase 1 item 1.13): token-scoped return request. The /track?t=
-- flow (migration 035) deliberately never collects the customer's phone, so
-- the phone-scoped public_create_return_request (017/023/027) always fails
-- with ORDER_NOT_FOUND for customers arriving from the order-confirmation
-- 'Track' button. This function resolves the order from the unguessable
-- tracking_token instead of number+phone, derives the phone for the request
-- row from the order snapshot, and reuses the exact eligibility checks of
-- the 027 phone variant.

CREATE OR REPLACE FUNCTION public_create_return_request_by_token(
  p_token text,
  p_item_id uuid,
  p_qty integer,
  p_reason text
) RETURNS jsonb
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
  v_sold integer;
  v_returned integer;
  v_pending integer;
  v_id uuid;
  v_norm_phone text;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_QTY');
  END IF;

  SELECT o.tenant_id, o.id, o.status, o.delivered_at, o.updated_at,
         o.customer_snapshot->>'phone'
    INTO v_tenant, v_order_id, v_status, v_delivered_at, v_updated_at, v_norm_phone
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.tracking_token = p_token
     AND NULLIF(trim(COALESCE(p_token, '')), '') IS NOT NULL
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

  -- customer_phone is NOT NULL: fall back to 'unknown' for legacy rows whose
  -- snapshot lacks a phone (never created by checkout, defensive only).
  v_norm_phone := COALESCE(NULLIF(normalize_pk_phone(v_norm_phone), ''), v_norm_phone, 'unknown');

  PERFORM set_config('app.tenant_id', v_tenant::text, true);
  INSERT INTO return_requests (tenant_id, order_id, order_item_id, customer_phone, reason, requested_qty)
  VALUES (v_tenant, v_order_id, p_item_id, v_norm_phone, p_reason, p_qty)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id::text);
END;
$$;
REVOKE ALL ON FUNCTION public_create_return_request_by_token(text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_create_return_request_by_token(text, uuid, integer, text) TO clothmarket;
