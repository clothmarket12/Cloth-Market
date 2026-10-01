-- 014_marketplace_city.sql
-- Push the marketplace city filter into SQL (M-14). The controller currently
-- post-filters in JS because the original function is owned by the postgres
-- superuser; apply this with 013_least_privilege_grants.sql as the superuser.
--
--   psql -U postgres -d clothmarket -f 014_marketplace_city.sql

-- The 008-era 2-arg overload must go: CREATE OR REPLACE cannot change a
-- signature, so keeping it would make 2-arg calls ambiguous. The 3-arg
-- version is dropped as well because RETURNS TABLE cannot be altered by
-- CREATE OR REPLACE (the image column was added later).
DROP FUNCTION IF EXISTS marketplace_search(text, integer);
DROP FUNCTION IF EXISTS marketplace_search(text, integer, text);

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
    AND (p_city IS NULL OR t.settings->>'city' = p_city)
    AND (p_q IS NULL OR p_q = ''
         OR p.name ILIKE '%' || p_q || '%'
         OR v.sku ILIKE '%' || p_q || '%')
  ORDER BY p.created_at DESC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION marketplace_search(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_search(text, integer, text) TO clothmarket;
