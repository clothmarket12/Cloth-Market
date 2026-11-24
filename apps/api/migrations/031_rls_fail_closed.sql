-- 031_rls_fail_closed.sql
-- Security audit cycle 1 remediation: make tenant_sequences and
-- role_assignments fail CLOSED (no unscoped access when the app.tenant_id GUC
-- is unset) and route every known unscoped code path through hardened
-- SECURITY DEFINER functions (search_path pinned, REVOKE from PUBLIC, narrow
-- EXECUTE grants to the application role).
--
-- subscriptions remains fail-open in this migration (its unscoped access is
-- exercised through the TypeORM billing repository); it is tracked as a
-- follow-up in audit cycle 2 with a repo conversion.

-- 1. Fail-closed policies (drop the fail-open pass-through from 024).
DROP POLICY IF EXISTS tenant_sequences_scope ON tenant_sequences;
CREATE POLICY tenant_sequences_scope ON tenant_sequences
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS role_assignments_scope ON role_assignments;
CREATE POLICY role_assignments_scope ON role_assignments
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- 2. SECURITY DEFINER wrappers for the unscoped code paths.
-- (a) Tenant middleware membership check.
CREATE OR REPLACE FUNCTION platform_active_role(p_user uuid, p_tenant uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ra.role::text
    FROM role_assignments ra
   WHERE ra.user_id = p_user
     AND ra.tenant_id = p_tenant
     AND COALESCE(ra.invite_status, 'active') = 'active'
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION platform_active_role(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_active_role(uuid, uuid) TO clothmarket;

-- (b) Staff-invite OTP activation (auth.resolveIdentity).
CREATE OR REPLACE FUNCTION platform_activate_staff_invites(p_user uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE role_assignments
     SET invite_status = 'active'
   WHERE user_id = p_user
     AND COALESCE(invite_status, 'active') = 'pending';
$$;
REVOKE ALL ON FUNCTION platform_activate_staff_invites(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_activate_staff_invites(uuid) TO clothmarket;

-- (c) Identity memberships (auth.resolveIdentity).
CREATE OR REPLACE FUNCTION platform_user_memberships(p_user uuid, p_preferred text)
RETURNS TABLE(tenant_id uuid, role text, tenant_name text, tenant_slug text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ra.tenant_id,
         ra.role::text,
         t.name,
         t.slug
    FROM role_assignments ra
    JOIN tenants t ON t.id = ra.tenant_id
   WHERE ra.user_id = p_user
     AND COALESCE(ra.invite_status, 'active') = 'active'
     AND t.status = 'approved'
     AND t.deleted_at IS NULL
   ORDER BY CASE WHEN ra.tenant_id::text = p_preferred THEN 0 ELSE 1 END, ra.created_at DESC;
$$;
REVOKE ALL ON FUNCTION platform_user_memberships(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_user_memberships(uuid, text) TO clothmarket;

-- (d) Static-PIN authorization lookup (auth.verifyManagerPin). The previous
-- role-less "NOT EXISTS" branch is removed here: only platform admins and
-- active owner/manager assignments for the requested tenant authorize.
CREATE OR REPLACE FUNCTION platform_authorized_pin_user(p_phone text, p_tenant uuid)
RETURNS TABLE(id uuid, manager_pin_hash text, pin_failed_attempts integer, is_locked boolean, authorized_role boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id,
         u.manager_pin_hash,
         COALESCE(u.pin_failed_attempts, 0)::integer,
         (u.pin_locked_until IS NOT NULL AND u.pin_locked_until > now()),
         (
           COALESCE(u.is_platform_admin, false) = true
           OR EXISTS (
             SELECT 1 FROM role_assignments ra
              WHERE ra.user_id = u.id
                AND ra.role::text IN ('owner', 'manager')
                AND COALESCE(ra.invite_status, 'active') = 'active'
                AND (p_tenant IS NULL OR ra.tenant_id = p_tenant)
           )
         )
    FROM users u
   WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
     AND COALESCE(u.status::text, 'active') = 'active'
   ORDER BY u.created_at ASC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION platform_authorized_pin_user(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_authorized_pin_user(text, uuid) TO clothmarket;

-- (e) Elevation eligibility (auth.isManagerOrOwner). Running as owner also
-- fixes the latent tenant-RLS blind spot in the previous customers EXISTS.
CREATE OR REPLACE FUNCTION platform_is_manager_or_owner(p_phone text, p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    EXISTS (
      SELECT 1 FROM users u
       WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
         AND COALESCE(u.is_platform_admin, false) = true
    )
    OR EXISTS (
      SELECT 1 FROM users u
      JOIN role_assignments ra ON ra.user_id = u.id
       WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
         AND ra.role::text IN ('owner', 'manager')
         AND COALESCE(ra.invite_status, 'active') = 'active'
         AND (p_tenant IS NULL OR ra.tenant_id = p_tenant)
    )
    OR (
      -- PIN-bearing user without roles: allow only global elevation (no tenant),
      -- matching the previous v2 hardening semantics.
      p_tenant IS NULL
      AND EXISTS (
        SELECT 1 FROM users u
         WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
           AND u.manager_pin_hash IS NOT NULL
      )
    );
$$;
REVOKE ALL ON FUNCTION platform_is_manager_or_owner(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_is_manager_or_owner(text, uuid) TO clothmarket;

-- (f) Staff management (staff.service) — list/upsert/update/delete/count.
CREATE OR REPLACE FUNCTION platform_list_staff(p_tenant uuid)
RETURNS TABLE(user_id uuid, phone text, name text, role text, invite_status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ra.user_id, u.phone, u.name, ra.role::text, COALESCE(ra.invite_status, 'active')
    FROM role_assignments ra
    JOIN users u ON u.id = ra.user_id
   WHERE ra.tenant_id = p_tenant
   ORDER BY ra.created_at ASC;
$$;
REVOKE ALL ON FUNCTION platform_list_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_staff(uuid) TO clothmarket;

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

CREATE OR REPLACE FUNCTION platform_staff_delete(p_user uuid, p_tenant uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH deleted AS (
    DELETE FROM role_assignments
     WHERE user_id = p_user AND tenant_id = p_tenant
     RETURNING user_id
  )
  SELECT EXISTS (SELECT 1 FROM deleted);
$$;
REVOKE ALL ON FUNCTION platform_staff_delete(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_staff_delete(uuid, uuid) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_staff_owner_count(p_tenant uuid, p_exclude uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) FROM role_assignments
   WHERE tenant_id = p_tenant
     AND role = 'owner'
     AND user_id <> p_exclude;
$$;
REVOKE ALL ON FUNCTION platform_staff_owner_count(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_staff_owner_count(uuid, uuid) TO clothmarket;

-- (g) Admin user management (admin.service listUsers/getUserById): return the
-- same row shape with the aggregated tenants jsonb so call sites only swap
-- the query text.
CREATE OR REPLACE FUNCTION platform_admin_users(p_search text, p_limit int, p_offset int)
RETURNS TABLE(id uuid, phone varchar, email text, name text, status text, locale varchar, created_at timestamptz, tenants jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.phone, u.email, u.name, u.status::text, u.locale, u.created_at,
         COALESCE(
           jsonb_agg(
             jsonb_build_object('tenantId', t.id::text, 'tenantName', t.name, 'role', ra.role::text)
           ) FILTER (WHERE ra.user_id IS NOT NULL),
           '[]'::jsonb
         )
    FROM users u
    LEFT JOIN role_assignments ra ON ra.user_id = u.id
    LEFT JOIN tenants t ON t.id = ra.tenant_id
   WHERE (p_search = '' OR u.phone ILIKE '%' || p_search || '%'
          OR COALESCE(u.email, '') ILIKE '%' || p_search || '%'
          OR u.name ILIKE '%' || p_search || '%')
   GROUP BY u.id, u.phone, u.email, u.name, u.status, u.locale, u.created_at
   ORDER BY u.created_at ASC, u.id ASC
   LIMIT p_limit OFFSET p_offset;
$$;
REVOKE ALL ON FUNCTION platform_admin_users(text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_admin_users(text, int, int) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_admin_users_count(p_search text)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*) FROM users u
   WHERE (p_search = '' OR u.phone ILIKE '%' || p_search || '%'
          OR COALESCE(u.email, '') ILIKE '%' || p_search || '%'
          OR u.name ILIKE '%' || p_search || '%');
$$;
REVOKE ALL ON FUNCTION platform_admin_users_count(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_admin_users_count(text) TO clothmarket;

CREATE OR REPLACE FUNCTION platform_admin_user(p_id uuid)
RETURNS TABLE(id uuid, phone varchar, email text, name text, status text, locale varchar, created_at timestamptz, tenants jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, u.phone, u.email, u.name, u.status::text, u.locale, u.created_at,
         COALESCE(
           jsonb_agg(
             jsonb_build_object('tenantId', t.id::text, 'tenantName', t.name, 'role', ra.role::text)
           ) FILTER (WHERE ra.user_id IS NOT NULL),
           '[]'::jsonb
         )
    FROM users u
    LEFT JOIN role_assignments ra ON ra.user_id = u.id
    LEFT JOIN tenants t ON t.id = ra.tenant_id
   WHERE u.id = p_id
   GROUP BY u.id, u.phone, u.email, u.name, u.status, u.locale, u.created_at;
$$;
REVOKE ALL ON FUNCTION platform_admin_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_admin_user(uuid) TO clothmarket;
