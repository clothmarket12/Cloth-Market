-- 050_admin_shop_workspace.sql
-- adm-25 (Phase 2 item 2.11): in-console shop workspace for platform admins
-- (FR-ADM-001). role_assignments had RLS enabled in 024 and was made
-- fail-closed in 031; the catalog/order/invoice/customer tables carry
-- FORCE RLS (024), so the platform-admin JWT (no tenant claim) can only
-- read them through SECURITY DEFINER wrappers — the established
-- cross-tenant pattern (outbox_stats 021/022, platform_admin_users 031).
-- Functions only: no CHECK constraints or index builds, so the DB-012
-- expand/contract guard passes as-is.

-- (a) Owner contact for the workspace header.
CREATE OR REPLACE FUNCTION platform_shop_owner(p_tenant uuid)
RETURNS TABLE(id uuid, name text, phone varchar, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.name, u.phone, u.email
    FROM users u
    JOIN role_assignments ra ON ra.user_id = u.id
   WHERE ra.tenant_id = p_tenant
     AND ra.role = 'owner'
     AND COALESCE(ra.invite_status, 'active') = 'active'
   ORDER BY ra.created_at ASC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION platform_shop_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_shop_owner(uuid) TO clothmarket;

-- (b) Workspace section counts.
CREATE OR REPLACE FUNCTION platform_shop_counts(p_tenant uuid)
RETURNS TABLE(products bigint, orders bigint, invoices bigint, customers bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT count(*) FROM products  WHERE tenant_id = p_tenant),
         (SELECT count(*) FROM orders    WHERE tenant_id = p_tenant),
         (SELECT count(*) FROM invoices  WHERE tenant_id = p_tenant),
         (SELECT count(*) FROM customers WHERE tenant_id = p_tenant);
$$;
REVOKE ALL ON FUNCTION platform_shop_counts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_shop_counts(uuid) TO clothmarket;
