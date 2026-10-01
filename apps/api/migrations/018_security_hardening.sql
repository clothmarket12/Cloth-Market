-- 018_security_hardening.sql
-- Phase 0 remediation (audit findings C-1/H-6/H-7):
--   1. Tenant-status checks on the public SECURITY DEFINER functions
--      (suspended/deleted shops must not stay trackable or accept returns).
--   2. SET search_path hardening + REVOKE FROM PUBLIC on the 017 functions
--      (017 originally omitted both).
-- SUPERUSER migration: CREATE OR REPLACE + REVOKE/GRANT on public functions.

-- order_public_lookup (005): re-assert with tenant-status guard.
CREATE OR REPLACE FUNCTION order_public_lookup(p_number text, p_phone text)
RETURNS TABLE (id uuid, tenant_id uuid, number text, status order_status, timeline jsonb, tracking_no text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.tenant_id, o.number, o.status, o.timeline, o.tracking_no
  FROM orders o
  JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
  WHERE o.number = p_number AND o.customer_snapshot->>'phone' = p_phone
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION order_public_lookup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_public_lookup(text, text) TO clothmarket;

-- public_create_return_request (017): tenant-status guard + hardening.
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
  v_sold integer;
  v_returned integer;
  v_pending integer;
  v_id uuid;
BEGIN
  SELECT o.tenant_id, o.id
    INTO v_tenant, v_order_id
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'approved' AND t.deleted_at IS NULL
   WHERE o.number = p_number
     AND o.customer_snapshot->>'phone' = p_phone;
  IF v_tenant IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  END IF;

  SELECT i.qty INTO v_sold
    FROM order_items i
   WHERE i.id = p_item_id AND i.order_id = v_order_id;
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

-- public_order_items (017): tenant-status guard + hardening.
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
     AND o.customer_snapshot->>'phone' = p_phone;
  IF v_order_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT i.id,
           i.name_snapshot,
           i.sku_snapshot,
           i.qty,
           i.unit_price_paisa,
           COALESCE(r.returned_qty, 0)::integer,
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
