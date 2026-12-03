-- 017_return_requests.sql
-- Customer returns portal (FR-ORD-008): customers request returns for order
-- lines from the public tracking page; shop staff approve/reject them.
-- SUPERUSER migration: 013 revoked blanket grants, so the app role cannot
-- create FK references on tenants/orders/order_items. Grants are restored
-- narrowly here (016 pattern).

CREATE TABLE IF NOT EXISTS return_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  customer_phone varchar(20) NOT NULL,
  reason text NOT NULL,
  requested_qty integer NOT NULL CHECK (requested_qty > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  resolution text,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE return_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS return_requests_tenant_scope ON return_requests;
CREATE POLICY return_requests_tenant_scope ON return_requests
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX IF NOT EXISTS return_requests_tenant_status_idx
  ON return_requests (tenant_id, status, created_at DESC);

-- At most one pending request per order line.
CREATE UNIQUE INDEX IF NOT EXISTS return_requests_one_pending_uniq
  ON return_requests (order_item_id) WHERE status = 'pending';

-- Public request creation (SECURITY DEFINER): the storefront has no tenant
-- context, so the function validates the phone against the order snapshot,
-- bounds the quantity against the sale, and inserts with app.tenant_id set
-- so the RLS policy passes.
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

-- Public item listing for the tracking page (return status per line).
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

-- Narrow grants for the application role (least privilege, 016 pattern).
GRANT SELECT, INSERT, UPDATE ON return_requests TO clothmarket;
GRANT EXECUTE ON FUNCTION public_create_return_request(text, text, uuid, integer, text) TO clothmarket;
GRANT EXECUTE ON FUNCTION public_order_items(text, text) TO clothmarket;
