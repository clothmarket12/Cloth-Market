-- Public order tracking lookup. SECURITY DEFINER lets the application role
-- resolve an order across tenants for the public /track endpoint without
-- weakening row-level security (Architecture.md section 5, FR-STF-005).
CREATE OR REPLACE FUNCTION order_public_lookup(p_number text, p_phone text)
RETURNS TABLE (id uuid, tenant_id uuid, number text, status order_status, timeline jsonb, tracking_no text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o.id, o.tenant_id, o.number, o.status, o.timeline, o.tracking_no
  FROM orders o
  WHERE o.number = p_number AND o.customer_snapshot->>'phone' = p_phone
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION order_public_lookup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_public_lookup(text, text) TO clothmarket;
