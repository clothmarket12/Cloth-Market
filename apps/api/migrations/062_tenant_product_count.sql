-- 062_tenant_product_count.sql
-- PERF-010 (4.10): store product_count on tenants and maintain it via
-- trigger so marketplace_shops() stops running count(DISTINCT p.id) over
-- tenants x products on every homepage load and sitemap crawl.
-- Super migration (prefix >= 13): marketplace_shops is owned by the
-- postgres superuser per the 014 header comment.

-- Step 0: block concurrent product writers for the sub-second migration.
-- Without this lock a product INSERT/UPDATE committed between the backfill
-- snapshot and this transaction's COMMIT would fire no trigger (the trigger
-- only becomes visible at COMMIT) and would be permanently undercounted.
-- SELECTs are unaffected; no deadlock risk (no code path locks tenants then
-- writes products).
LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE;

-- Step 1: derived column (constant default, instant in PG11+, no rewrite).
ALTER TABLE tenants ADD COLUMN product_count integer NOT NULL DEFAULT 0;

-- Step 2: backfill under the lock, so every committed product write is
-- either inside the snapshot or fires the trigger created in step 3.
UPDATE tenants t
   SET product_count = c.n
  FROM (SELECT tenant_id, count(*) AS n
          FROM products WHERE status = 'active' GROUP BY tenant_id) c
 WHERE c.tenant_id = t.id;

-- Step 3: trigger (SECURITY DEFINER + search_path, house pattern 008/038,
-- bypasses RLS).
CREATE OR REPLACE FUNCTION maintain_tenant_product_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'active' THEN
      UPDATE tenants SET product_count = product_count + 1 WHERE id = NEW.tenant_id;
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status = 'active' THEN
      UPDATE tenants SET product_count = GREATEST(product_count - 1, 0) WHERE id = OLD.tenant_id;
    END IF;
  ELSIF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id THEN
    IF OLD.status = 'active' THEN
      UPDATE tenants SET product_count = GREATEST(product_count - 1, 0) WHERE id = OLD.tenant_id;
    END IF;
    IF NEW.status = 'active' THEN
      UPDATE tenants SET product_count = product_count + 1 WHERE id = NEW.tenant_id;
    END IF;
  ELSIF NEW.status = 'active' AND OLD.status IS DISTINCT FROM 'active' THEN
    UPDATE tenants SET product_count = product_count + 1 WHERE id = NEW.tenant_id;
  ELSIF OLD.status = 'active' AND NEW.status IS DISTINCT FROM 'active' THEN
    UPDATE tenants SET product_count = GREATEST(product_count - 1, 0) WHERE id = NEW.tenant_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION maintain_tenant_product_count() FROM PUBLIC;
DROP TRIGGER IF EXISTS products_tenant_count_trg ON products;
CREATE TRIGGER products_tenant_count_trg
  AFTER INSERT OR UPDATE OF status, tenant_id OR DELETE ON products
  FOR EACH ROW
  EXECUTE FUNCTION maintain_tenant_product_count();

-- Step 4: marketplace_shops() becomes a plain scan of the small tenants
-- table. Same RETURNS TABLE signature -> CREATE OR REPLACE works without
-- DROP (cf. 014 which had to DROP because the signature changed).
CREATE OR REPLACE FUNCTION marketplace_shops()
RETURNS TABLE (slug text, shop_name text, city text, product_count bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.slug, t.name, NULLIF(t.settings->>'city', ''), t.product_count
  FROM tenants t
  WHERE t.status = 'approved' AND t.deleted_at IS NULL;
$$;
REVOKE ALL ON FUNCTION marketplace_shops() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION marketplace_shops() TO clothmarket;
