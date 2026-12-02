-- 085_plan_upsert_security_definer.sql
-- SYS4-SEC-001: move admin plan writes behind SECURITY DEFINER functions and
-- drop the wide INSERT/UPDATE/DELETE grants migration 081 added to the shared
-- clothmarket role.
--
-- The clothmarket role (inherited by clothmarket_app, the API's single DB
-- login) serves EVERY request — tenant and platform-admin alike. 081 widened
-- it to write the RLS-less plans table (commission_bps, commission_cap_paisa,
-- prices, limits, active) so the admin console's direct INSERT/UPDATE would
-- succeed, silently undoing the read-only platform-table boundary that 013
-- established for plans. That removes defense-in-depth: any future injection
-- or mis-scoped query in a tenant request could mutate global plan economics.
--
-- Fix: route createPlan/updatePlan through SECURITY DEFINER functions (the
-- established platform pattern — platform_list_shops 069, platform_run_dunning
-- 076), then revoke the direct write grants so the app role keeps only SELECT
-- on plans. The admin lane is authorized by requireAdmin in the controller,
-- not by table privileges.

-- (a) Insert a plan (createPlan). The caller generates the UUID.
CREATE OR REPLACE FUNCTION platform_insert_plan(
  p_id uuid,
  p_name text,
  p_monthly_price_paisa bigint,
  p_yearly_price_paisa bigint,
  p_limits jsonb,
  p_commission_bps integer,
  p_commission_cap_paisa bigint,
  p_active boolean
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO plans (id, name, monthly_price_paisa, yearly_price_paisa, limits, commission_bps, commission_cap_paisa, active)
  VALUES (p_id, p_name, p_monthly_price_paisa, p_yearly_price_paisa, p_limits, p_commission_bps, p_commission_cap_paisa, p_active)
  RETURNING id;
$$;
REVOKE ALL ON FUNCTION platform_insert_plan(uuid, text, bigint, bigint, jsonb, integer, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_insert_plan(uuid, text, bigint, bigint, jsonb, integer, bigint, boolean) TO clothmarket;

-- (b) Update a plan (updatePlan). COALESCE semantics preserve the partial-update
--     contract; p_cap_set distinguishes "cap not provided" (keep existing) from
--     "cap explicitly cleared" (set NULL). Returns whether a row matched.
CREATE OR REPLACE FUNCTION platform_update_plan(
  p_id uuid,
  p_name text,
  p_monthly_price_paisa bigint,
  p_yearly_price_paisa bigint,
  p_limits jsonb,
  p_commission_bps integer,
  p_cap_set boolean,
  p_commission_cap_paisa bigint,
  p_active boolean
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH updated AS (
    UPDATE plans
       SET name = COALESCE(p_name, name),
           monthly_price_paisa = COALESCE(p_monthly_price_paisa, monthly_price_paisa),
           yearly_price_paisa = COALESCE(p_yearly_price_paisa, yearly_price_paisa),
           limits = COALESCE(p_limits, limits),
           commission_bps = COALESCE(p_commission_bps, commission_bps),
           commission_cap_paisa = CASE WHEN p_cap_set THEN p_commission_cap_paisa ELSE commission_cap_paisa END,
           active = COALESCE(p_active, active)
     WHERE id = p_id
     RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM updated);
$$;
REVOKE ALL ON FUNCTION platform_update_plan(uuid, text, bigint, bigint, jsonb, integer, boolean, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_update_plan(uuid, text, bigint, bigint, jsonb, integer, boolean, bigint, boolean) TO clothmarket;

-- (c) Drop the wide write grants 081 added; plans returns to SELECT-only for
--     the shared app role (the SECURITY DEFINER functions execute as their
--     owner, so the app role still writes through them).
REVOKE INSERT, UPDATE, DELETE ON plans FROM clothmarket;
