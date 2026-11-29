-- 063_pos_cart_prune.sql
-- PERF-014 (4.11): expire stale open POS carts. A replay whose checkout
-- response is lost (or a legacy multi-call replay that died mid-sequence)
-- leaves an 'open' pos_carts row, and nothing ever marks carts expired.
-- pos_carts is RLS-forced (023/024) and fail-closed for the app role, so the
-- background pruner goes through this SECURITY DEFINER wrapper (owner =
-- postgres, so RLS is bypassed) — the established cross-tenant pattern
-- (015, 050).
--
--   psql -U postgres -d clothmarket -f 063_pos_cart_prune.sql

CREATE OR REPLACE FUNCTION pos_expire_stale_carts(max_age_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH expired AS (
    UPDATE pos_carts
       SET status = 'expired', updated_at = now()
     WHERE status IN ('open', 'held')
       AND updated_at < now() - make_interval(hours => max_age_hours)
    RETURNING id
  )
  SELECT count(*)::integer FROM expired;
$$;

REVOKE ALL ON FUNCTION pos_expire_stale_carts(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos_expire_stale_carts(integer) TO clothmarket;
