-- migrate: non-transactional
-- 060_marketplace_search_keyset.sql
-- PERF-009 (4.9) + PERF-022 (4.16): keyset pagination, server-side price
-- cap, and LIMIT pushdown for marketplace_search.
--
-- Expand: a NEW 6-arg overload (declared WITHOUT defaults so 2/3/4-arg calls
-- keep resolving uniquely to the legacy 4-arg overload from 027 during the
-- rolling-deploy window — defaults on a sibling overload would make the
-- short arities ambiguous, 42725). Contract: 061 drops the legacy overloads
-- after the API deploy with the keyset controller settles.
--
-- Keyset cursor: rows return `cursor` (full-precision UTC microsecond
-- string). Clients MUST echo it verbatim as `before` — node-postgres parses
-- timestamptz into a JS Date and would truncate `created_at` to millisecond
-- precision, silently dropping rows sharing the cursor's microsecond.
--
-- The q predicate lives INSIDE the LATERAL so a product matches when ANY
-- variant's SKU matches (migration 027 semantics; 034's trgm indexes back
-- the name arm).

CREATE INDEX CONCURRENTLY IF NOT EXISTS products_marketplace_created_idx
  ON products (created_at DESC, id ASC) WHERE status = 'active';

CREATE OR REPLACE FUNCTION marketplace_search(
  p_q text,
  p_limit integer,
  p_city text,
  p_max_price bigint,
  p_before timestamptz,
  p_before_id uuid
)
RETURNS TABLE (
  product_id uuid, product_name text, sku text, price_paisa bigint, stock integer,
  shop_slug text, shop_name text, city text, image text,
  created_at timestamptz, cursor text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.name, v.sku, v.price_paisa, v.stock, t.slug, t.name,
         NULLIF(t.settings->>'city', ''), NULLIF(p.images->>0, ''), p.created_at,
         to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    FROM products p
    JOIN tenants t ON t.id = p.tenant_id
    JOIN LATERAL (
      SELECT v2.sku, v2.price_paisa, v2.stock
        FROM variants v2
       WHERE v2.product_id = p.id
         AND (p_q IS NULL OR p_q = ''
              OR p.name ILIKE '%' || p_q || '%'
              OR v2.sku ILIKE '%' || p_q || '%')
       ORDER BY (v2.stock > 0) DESC, v2.price_paisa ASC, v2.created_at ASC
       LIMIT 1) v ON TRUE
   WHERE p.status = 'active' AND t.status = 'approved' AND t.deleted_at IS NULL
     AND (p_city IS NULL OR p_city = '' OR lower(COALESCE(t.settings->>'city','')) = lower(p_city))
     AND (p_max_price IS NULL OR v.price_paisa <= p_max_price)
     AND (p_before IS NULL OR p_before_id IS NULL
          OR p.created_at < p_before
          OR (p.created_at = p_before AND p.id > p_before_id))
   ORDER BY p.created_at DESC, p.id ASC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100);
$$;
REVOKE ALL ON FUNCTION marketplace_search(text, integer, text, bigint, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_search(text, integer, text, bigint, timestamptz, uuid) TO clothmarket;
