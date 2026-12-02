-- 086_drop_admin_role_enum.sql
-- SYS4-SEC-003: remove the dead 'admin' value from the tenant role_name enum.
--
-- The platform-admin lane is dispatched exclusively on the DB-backed
-- is_platform_admin claim (users.is_platform_admin), never on a
-- role_assignments.role string. The role_name enum still carried 'admin' as a
-- leftover from 001, and the tenant middleware historically keyed its
-- platform-admin lane on role='admin', so a tenant user whose
-- role_assignments row ever held 'admin' was routed into the platform lane and
-- 403 ADMIN_ACCESS_REVOKED on every tenant endpoint (full lockout).
--
-- No application code path creates a role='admin' assignment (staff invites
-- are restricted to 'owner'/'manager'/'staff'), so this migration only needs a
-- defensive re-map of any hand-inserted legacy rows and a type rebuild.
--
-- PostgreSQL has no ALTER TYPE ... DROP VALUE, so the type is rebuilt:
--   1. re-map any legacy 'admin' rows to 'owner';
--   2. drop the two functions whose signatures reference role_name;
--   3. rename the old type, create the new one without 'admin';
--   4. rebind role_assignments.role to the new type;
--   5. recreate the staff functions against the new type and drop the old.
-- All statements are transactional and run under migrate:super (013+).

-- 1. Defensive re-map of legacy rows (never created by app code today).
UPDATE role_assignments SET role = 'owner' WHERE role = 'admin';

-- 2. Drop the staff helpers whose argument type references role_name before the
--    rename (their signatures are bound to the old type's OID).
DROP FUNCTION IF EXISTS platform_staff_invite_upsert(uuid, uuid, role_name);
DROP FUNCTION IF EXISTS platform_staff_update_role(uuid, uuid, role_name);

-- 3. Rebuild the enum without 'admin'.
ALTER TYPE role_name RENAME TO role_name_legacy;

CREATE TYPE role_name AS ENUM ('owner', 'staff', 'manager', 'customer');

-- 4. Rebind the column (all values are already in the new enum's domain).
ALTER TABLE role_assignments
  ALTER COLUMN role TYPE role_name
  USING (role::text::role_name);

-- 5. Recreate the staff helpers against the new type (bodies identical to 031).
CREATE OR REPLACE FUNCTION platform_staff_invite_upsert(p_user uuid, p_tenant uuid, p_role role_name)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
  VALUES (p_user, p_tenant, p_role, 'pending')
  ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role;
$$;
REVOKE ALL ON FUNCTION platform_staff_invite_upsert(uuid, uuid, role_name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_staff_invite_upsert(uuid, uuid, role_name) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_staff_update_role(p_user uuid, p_tenant uuid, p_role role_name)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH updated AS (
    UPDATE role_assignments SET role = p_role
     WHERE user_id = p_user AND tenant_id = p_tenant
     RETURNING user_id
  )
  SELECT EXISTS (SELECT 1 FROM updated);
$$;
REVOKE ALL ON FUNCTION platform_staff_update_role(uuid, uuid, role_name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_staff_update_role(uuid, uuid, role_name) TO clothmarket;

DROP TYPE role_name_legacy;
