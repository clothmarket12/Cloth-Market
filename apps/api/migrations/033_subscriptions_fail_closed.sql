-- 033_subscriptions_fail_closed.sql
-- Audit cycle 2 remediation:
--  1. subscriptions becomes fail-closed; unscoped paths route through
--     SECURITY DEFINER functions (admin listing + dunning).
--  2. Outbox attempt semantics: attempts now count FAILED attempts (incremented
--     in outbox_mark_retry) instead of claims, so a crashing worker no longer
--     burns attempts before any delivery is attempted.

-- 1. Fail-closed subscriptions policy.
DROP POLICY IF EXISTS subscriptions_scope ON subscriptions;
CREATE POLICY subscriptions_scope ON subscriptions
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Cross-tenant active subscription listing (admin shops/MRR path).
CREATE OR REPLACE FUNCTION platform_list_subscriptions()
RETURNS TABLE(
  id uuid, tenant_id uuid, plan_id uuid, plan_name text, cycle text, status text,
  current_period_end timestamptz, payment_ref text, cancel_reason text,
  cancelled_at timestamptz, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.tenant_id, s.plan_id, p.name, s.cycle, s.status::text,
         s.current_period_end, s.payment_ref, s.cancel_reason, s.cancelled_at, s.created_at
    FROM subscriptions s
    JOIN plans p ON p.id = s.plan_id
   WHERE s.status IN ('active', 'trial', 'dunning')
   ORDER BY s.created_at DESC;
$$;
REVOKE ALL ON FUNCTION platform_list_subscriptions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_subscriptions() TO clothmarket;

-- Dunning pass (admin on-demand run).
CREATE OR REPLACE FUNCTION platform_run_dunning()
RETURNS TABLE(dunning int, suspended int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_dunning int;
  n_suspended int;
BEGIN
  UPDATE subscriptions SET status = 'dunning', updated_at = now()
   WHERE status IN ('trial', 'active') AND current_period_end < now();
  GET DIAGNOSTICS n_dunning = ROW_COUNT;

  UPDATE subscriptions SET status = 'suspended', updated_at = now()
   WHERE status = 'dunning' AND current_period_end < now() - interval '3 days';
  GET DIAGNOSTICS n_suspended = ROW_COUNT;

  RETURN QUERY SELECT n_dunning, n_suspended;
END;
$$;
REVOKE ALL ON FUNCTION platform_run_dunning() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_run_dunning() TO clothmarket;

-- 2. Outbox: count failed attempts, not claims.
CREATE OR REPLACE FUNCTION outbox_claim_batch(p_batch int)
RETURNS TABLE(id uuid, tenant_id uuid, kind text, payload jsonb, attempts int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
    UPDATE outbox_events e
    SET status = 'processing', updated_at = now()
    WHERE e.id IN (
      SELECT o.id
      FROM outbox_events o
      WHERE o.status = 'pending' AND o.next_attempt_at <= now() AND o.attempts < 8
      ORDER BY o.created_at
      LIMIT p_batch
      FOR UPDATE SKIP LOCKED
    )
    RETURNING e.id, e.tenant_id, e.kind, e.payload, e.attempts;
END;
$$;
REVOKE ALL ON FUNCTION outbox_claim_batch(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_claim_batch(int) TO clothmarket;

-- Re-queue a failed delivery attempt for a later claim (backoff); attempts
-- now increments HERE so each retry consumes one of the 8 allowed attempts.
CREATE OR REPLACE FUNCTION outbox_mark_retry(p_id uuid, p_delay_seconds int)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
  SET status = 'pending', next_attempt_at = now() + make_interval(secs => p_delay_seconds),
      attempts = attempts + 1, updated_at = now()
  WHERE id = p_id;
END;
$$;
REVOKE ALL ON FUNCTION outbox_mark_retry(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_mark_retry(uuid, int) TO clothmarket;
