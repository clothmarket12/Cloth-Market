-- 015_admin_set_shop_status.sql
-- Under 013's least-privilege grants the app role can no longer UPDATE the
-- platform-level tenants table directly. Admin lifecycle changes go through
-- this SECURITY DEFINER function (owner = postgres, so RLS is bypassed) with
-- EXECUTE granted to the application role only.
--
--   psql -U postgres -d clothmarket -f 015_admin_set_shop_status.sql

CREATE OR REPLACE FUNCTION admin_set_shop_status(p_id uuid, p_status shop_status)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant tenants%ROWTYPE;
BEGIN
  UPDATE tenants SET status = p_status, updated_at = now()
  WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;
  SELECT * INTO v_tenant FROM tenants WHERE id = p_id;
  RETURN jsonb_build_object(
    'id', v_tenant.id::text,
    'slug', v_tenant.slug,
    'name', v_tenant.name,
    'city', NULLIF(v_tenant.settings->>'city', ''),
    'status', v_tenant.status::text,
    'created_at', v_tenant.created_at::text
  );
END;
$$;

REVOKE ALL ON FUNCTION admin_set_shop_status(uuid, shop_status) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_set_shop_status(uuid, shop_status) TO clothmarket;
