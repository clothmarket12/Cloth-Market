-- Marketplace discovery (FR-MKT-001..005): public cross-shop projections.
-- SECURITY DEFINER keeps row-level security intact for the application role
-- while exposing only active products from approved, non-deleted shops.

CREATE OR REPLACE FUNCTION marketplace_search(p_q text, p_limit integer DEFAULT 40)
RETURNS TABLE (
  product_id uuid, product_name text, sku text, price_paisa bigint, stock integer,
  shop_slug text, shop_name text, city text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.name, v.sku, v.price_paisa, v.stock,
         t.slug, t.name, NULLIF(t.settings->>'city', '')
  FROM products p
  JOIN variants v ON v.product_id = p.id
  JOIN tenants t ON t.id = p.tenant_id
  WHERE p.status = 'active'
    AND t.status = 'approved'
    AND t.deleted_at IS NULL
    AND (p_q IS NULL OR p_q = ''
         OR p.name ILIKE '%' || p_q || '%'
         OR v.sku ILIKE '%' || p_q || '%')
  ORDER BY p.created_at DESC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION marketplace_shops()
RETURNS TABLE (slug text, shop_name text, city text, product_count bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.slug, t.name, NULLIF(t.settings->>'city', ''), count(DISTINCT p.id)
  FROM tenants t
  LEFT JOIN products p ON p.tenant_id = t.id AND p.status = 'active'
  WHERE t.status = 'approved' AND t.deleted_at IS NULL
  GROUP BY t.id;
$$;

REVOKE ALL ON FUNCTION marketplace_search(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION marketplace_shops() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_search(text, integer) TO clothmarket;
GRANT EXECUTE ON FUNCTION marketplace_shops() TO clothmarket;

-- Demo shop city for the directory
UPDATE tenants SET settings = jsonb_set(settings, '{city}', '"Lahore"')
WHERE slug = 'demo-shop';
