-- 079_subscription_gate_terminal_states.sql
-- SYS2-backend-api-001 / SYS2-DB-001 / SYS2-DB-002 / SYS2-DB-005.
--
-- tenant_subscription_state() (076) matched with EXISTS-ANY over every row and
-- fell through to ELSE 'ok'. Two lifecycle states therefore failed OPEN:
--   * a tenant whose rows are all 'cancelled' with a past current_period_end
--     (self-serve cancel keeps the paid-through end; nothing re-blocks once the
--     grace ends) matched no branch -> 'ok' forever;
--   * a 'pending_payment'-only tenant (documented as "grants NO entitlements")
--     matched no branch -> 'ok'.
-- It also evaluated the relaxed cancelled-grace branch BEFORE suspended, so a
-- retired cancelled row with a future end (admin reassign yearly -> monthly,
-- before 079's subscribe() fix) could mask a suspended live subscription.
--
-- 079 re-creates the function with getLatestSubscription's rank-the-row
-- semantics (effective > suspended > cancelled-within-period > pending >
-- cancelled-ended). One authoritative row decides, so a retired row can never
-- resurrect a shop and a suspended live row always blocks. 'ok' is now
-- reserved for (a) an effective row covering today, (b) a cancelled row still
-- inside its paid-through grace, and (c) a tenant with NO billing rows (free/
-- trial-seeded shops). 'pending' and 'cancelled' are distinct non-ok values the
-- gate maps to its 403; the existing 'expired'/'suspended' values are kept.
--
-- Also adds pos_prune_terminal_carts(): terminal 'completed'/'expired' carts
-- were never pruned (063 only flips stale open/held carts to 'expired'), so
-- every POS sale left a permanent jsonb-heavy row. The retention pass calls
-- this behind RETENTION_SCHEDULER_ENABLED.

CREATE OR REPLACE FUNCTION tenant_subscription_state(p_tenant uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ranked AS (
    SELECT
      CASE
        WHEN status::text IN ('active', 'trial', 'dunning') THEN 0
        WHEN status::text = 'suspended' THEN 1
        WHEN status::text = 'cancelled' AND current_period_end > now() THEN 2
        WHEN status::text = 'pending_payment' THEN 3
        WHEN status::text = 'cancelled' THEN 4
        ELSE 5 -- unknown/legacy status: fail closed below
      END AS rank,
      status::text AS status,
      current_period_end,
      created_at
      FROM subscriptions
     WHERE tenant_id = p_tenant
  )
  SELECT COALESCE((
    SELECT CASE
      WHEN rank = 0 AND current_period_end >= now() THEN 'ok'
      WHEN rank = 0 THEN 'expired'
      WHEN rank = 1 THEN 'suspended'
      WHEN rank = 2 THEN 'ok'
      WHEN rank = 3 THEN 'pending'
      WHEN rank = 4 THEN 'cancelled'
      ELSE 'expired'
    END
      FROM ranked
     ORDER BY rank ASC, created_at DESC
     LIMIT 1
  ), 'ok');
$$;
REVOKE ALL ON FUNCTION tenant_subscription_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_subscription_state(uuid) TO clothmarket;

-- SYS2-DB-005: terminal cart retention. The app role has no unconditional
-- DELETE path here; a SECURITY DEFINER wrapper mirrors pruner 063/058 and
-- deletes in bounded batches so a large backlog never holds a long lock.
CREATE OR REPLACE FUNCTION pos_prune_terminal_carts(p_older_than interval DEFAULT interval '90 days')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  total integer := 0;
  n integer;
BEGIN
  LOOP
    DELETE FROM pos_carts
    WHERE id IN (
      SELECT id FROM pos_carts
       WHERE status IN ('completed', 'expired')
         AND updated_at < now() - p_older_than
       LIMIT 1000
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION pos_prune_terminal_carts(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos_prune_terminal_carts(interval) TO clothmarket;
