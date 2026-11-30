-- 076_platform_dunning_details.sql
-- SYS-ADM-001 / SYS-DB-007.
--
-- (a) platform_run_dunning() now returns the affected tenant ids alongside the
--     counts so the caller can send a per-shop in-app/SMS notice and write one
--     audit row per affected tenant (previously only an aggregate count row).
--     The return type changes, so the old signature is dropped first.
-- (b) tenant_subscription_state() is a request-time, RLS-safe reader: it is
--     the gate used by POS/storefront checkout to stop sales on an ended
--     subscription. A future-end cancelled subscription (paid-through grace)
--     keeps the shop usable, matching the finding's recommendation.
--     'ok' | 'expired' | 'suspended'.
--
-- CREATE OR REPLACE cannot change a function's OUT columns, so the old
-- two-column signature is retired before the detailed one is created.
DROP FUNCTION IF EXISTS platform_run_dunning();

CREATE OR REPLACE FUNCTION platform_run_dunning()
RETURNS TABLE(dunning int, suspended int, dunning_tenants uuid[], suspended_tenants uuid[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dunning uuid[] := '{}';
  v_suspended uuid[] := '{}';
BEGIN
  WITH updated AS (
    UPDATE subscriptions SET status = 'dunning', updated_at = now()
     WHERE status IN ('trial', 'active') AND current_period_end < now()
     RETURNING tenant_id
  )
  SELECT COALESCE(array_agg(tenant_id), '{}') INTO v_dunning FROM updated;

  WITH updated AS (
    UPDATE subscriptions SET status = 'suspended', updated_at = now()
     WHERE status = 'dunning' AND current_period_end < now() - interval '3 days'
     RETURNING tenant_id
  )
  SELECT COALESCE(array_agg(tenant_id), '{}') INTO v_suspended FROM updated;

  RETURN QUERY SELECT COALESCE(array_length(v_dunning, 1), 0),
                      COALESCE(array_length(v_suspended, 1), 0),
                      v_dunning,
                      v_suspended;
END;
$$;
REVOKE ALL ON FUNCTION platform_run_dunning() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_run_dunning() TO clothmarket;

-- Request-time subscription gate (SYS-DB-007). A paid period that ended is not
-- usable unless a cancelled row still covers today (paid-through grace); a
-- suspended subscription blocks. Tenants with no subscription rows (free/trial
-- shops seeded without billing) are left alone.
CREATE OR REPLACE FUNCTION tenant_subscription_state(p_tenant uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM subscriptions
       WHERE tenant_id = p_tenant
         AND status::text = 'cancelled'
         AND current_period_end > now()
    ) THEN 'ok'
    WHEN EXISTS (
      SELECT 1 FROM subscriptions
       WHERE tenant_id = p_tenant
         AND status::text = 'suspended'
    ) THEN 'suspended'
    WHEN EXISTS (
      SELECT 1 FROM subscriptions
       WHERE tenant_id = p_tenant
         AND status::text IN ('active', 'trial', 'dunning')
         AND current_period_end >= now()
    ) THEN 'ok'
    WHEN EXISTS (
      SELECT 1 FROM subscriptions
       WHERE tenant_id = p_tenant
         AND status::text IN ('active', 'trial', 'dunning')
         AND current_period_end < now()
    ) THEN 'expired'
    ELSE 'ok'
  END;
$$;
REVOKE ALL ON FUNCTION tenant_subscription_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_subscription_state(uuid) TO clothmarket;
