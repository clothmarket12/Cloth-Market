-- FR-AUTH-LOGIN: the public /auth/login flow must resolve the user's primary
-- staff membership (owner/manager/staff) without a tenant context — the
-- role_assignments FORCE-RLS policy would otherwise filter every row on the
-- public path. SECURITY DEFINER, like the other platform_* readers.
CREATE OR REPLACE FUNCTION platform_user_primary_membership(p_user uuid)
RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id, role
    FROM role_assignments
   WHERE user_id = p_user
     AND invite_status = 'active'
     AND role IN ('owner', 'manager', 'staff')
   ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END
   LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION platform_user_primary_membership(uuid) TO clothmarket;
