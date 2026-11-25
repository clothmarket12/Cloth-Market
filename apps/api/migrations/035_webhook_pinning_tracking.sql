-- 035: Webhook DNS pinning + per-order public tracking tokens
-- (audit cycle deferrals: SSRF DNS-rebinding defense, non-enumerable tracking links)

-- 1. Webhook endpoints pin the resolved IPs of their hostname at registration.
--    Delivery re-resolves and fails if the resolution drifts (DNS rebinding).
ALTER TABLE webhook_endpoints ADD COLUMN IF NOT EXISTS pinned_ips text[];

-- 2. Per-order unguessable public tracking tokens for storefront orders.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_token text;
CREATE UNIQUE INDEX IF NOT EXISTS orders_tracking_token_uniq
  ON orders (tracking_token)
  WHERE tracking_token IS NOT NULL;

-- Backfill existing storefront orders so previously placed orders can also be
-- tracked via token links.
UPDATE orders
   SET tracking_token = md5(id::text || random()::text || clock_timestamp()::text)
 WHERE tracking_token IS NULL
   AND source = 'storefront';

-- 3. Public tracking lookup by token. SECURITY DEFINER (spans tenants) exactly
--    like order_public_lookup; approved tenants only; 128-bit random tokens
--    make enumeration infeasible.
DROP FUNCTION IF EXISTS order_public_lookup_by_token(text);
CREATE OR REPLACE FUNCTION order_public_lookup_by_token(p_token text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  number text,
  status order_status,
  timeline jsonb,
  tracking_no text,
  delivered_at timestamptz,
  phone text,
  slug text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT o.id,
         o.tenant_id,
         o.number,
         o.status,
         o.timeline,
         o.tracking_no,
         o.delivered_at,
         o.customer_snapshot->>'phone',
         t.slug
    FROM orders o
    JOIN tenants t ON t.id = o.tenant_id
                  AND t.status = 'approved'
                  AND t.deleted_at IS NULL
   WHERE o.tracking_token = p_token
     AND NULLIF(trim(COALESCE(p_token, '')), '') IS NOT NULL
   ORDER BY o.created_at DESC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION order_public_lookup_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_public_lookup_by_token(text) TO clothmarket;
