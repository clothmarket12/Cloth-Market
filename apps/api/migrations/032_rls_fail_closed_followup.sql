-- 032_rls_fail_closed_followup.sql
-- Cycle-1 remediation follow-up:
--  1. next_tenant_seq must run SECURITY DEFINER — its callers (POS checkout)
--     do not set the tenant GUC, so the 031 fail-closed policy rejected the
--     insert. The function is tenant-safe by its explicit p_tenant argument.
--  2. platform_authorized_pin_user gains a dev-only role-less branch so the
--     DEV_AUTH_ENABLED test harness keeps working while production stays
--     fail-closed.
--  3. platform_is_manager_or_owner's global-PIN branch excludes users that
--     hold any role assignment (staff must not global-elevate).

-- 1. SECURITY DEFINER sequence allocator.
DROP FUNCTION IF EXISTS next_tenant_seq(uuid, text);
CREATE OR REPLACE FUNCTION next_tenant_seq(p_tenant uuid, p_kind text)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO tenant_sequences (tenant_id, kind, next_value)
  VALUES (p_tenant, p_kind, 1)
  ON CONFLICT (tenant_id, kind)
  DO UPDATE SET next_value = tenant_sequences.next_value + 1
  RETURNING next_value;
$$;
REVOKE ALL ON FUNCTION next_tenant_seq(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION next_tenant_seq(uuid, text) TO clothmarket;

-- 2. Dev-only role-less PIN authorization branch.
DROP FUNCTION IF EXISTS platform_authorized_pin_user(text, uuid);
CREATE OR REPLACE FUNCTION platform_authorized_pin_user(p_phone text, p_tenant uuid, p_dev_roleless boolean)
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
           OR (
             p_dev_roleless
             AND NOT EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id = u.id)
           )
         )
    FROM users u
   WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
     AND COALESCE(u.status::text, 'active') = 'active'
   ORDER BY u.created_at ASC
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION platform_authorized_pin_user(text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_authorized_pin_user(text, uuid, boolean) TO clothmarket;

-- 3. Tighten the global-PIN branch (exclude role holders).
DROP FUNCTION IF EXISTS platform_is_manager_or_owner(text, uuid);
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
      p_tenant IS NULL
      AND EXISTS (
        SELECT 1 FROM users u
         WHERE (u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone)
           AND u.manager_pin_hash IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM users u
        JOIN role_assignments ra ON ra.user_id = u.id
         WHERE u.phone = p_phone OR normalize_pk_phone(u.phone) = p_phone OR u.id::text = p_phone
      )
    );
$$;
REVOKE ALL ON FUNCTION platform_is_manager_or_owner(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_is_manager_or_owner(text, uuid) TO clothmarket;
