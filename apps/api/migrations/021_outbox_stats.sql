-- 021: Outbox observability for the platform admin. Cross-tenant reads run
-- through SECURITY DEFINER functions (RLS on outbox_events is fail-closed for
-- the app role), so the admin can see the whole delivery queue without
-- widening app-role grants.

CREATE OR REPLACE FUNCTION outbox_stats()
RETURNS TABLE(status text, n bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT status, count(*)::bigint
  FROM outbox_events
  GROUP BY status
  ORDER BY status;
$$;

CREATE OR REPLACE FUNCTION outbox_recent(p_limit int)
RETURNS TABLE(
  id uuid, tenant_id uuid, kind text, status text, attempts int,
  last_error text, next_attempt_at timestamptz, created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id, tenant_id, kind, status, attempts, last_error, next_attempt_at, created_at
  FROM outbox_events
  ORDER BY created_at DESC
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION outbox_stats() FROM PUBLIC;
REVOKE ALL ON FUNCTION outbox_recent(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_stats() TO clothmarket;
GRANT EXECUTE ON FUNCTION outbox_recent(int) TO clothmarket;
