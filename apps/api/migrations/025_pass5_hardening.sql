-- 025: Pass-5 Production Hardening & Multi-Replica Readiness
-- P5-DB01: Redefine outbox_retry(p_id uuid) removing non-existent columns locked_at and locked_by.
-- PR4-01: Ensure rate_limit_buckets index and cleanup support for multi-replica eviction.

-- 1. Redefine outbox_retry without non-existent locked_at / locked_by columns (P5-DB01)
CREATE OR REPLACE FUNCTION outbox_retry(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
     SET status = 'pending',
         attempts = 0,
         next_attempt_at = now(),
         updated_at = now()
   WHERE id = p_id;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION outbox_retry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_retry(uuid) TO clothmarket;

-- 2. Index on rate_limit_buckets.reset_at for fast eviction queries (PR4-01 / P5-B02)
CREATE INDEX IF NOT EXISTS rate_limit_buckets_reset_idx ON rate_limit_buckets (reset_at);

-- 3. Dedicated cleanup function for expired rate limit buckets
CREATE OR REPLACE FUNCTION prune_rate_limit_buckets(p_older_than interval DEFAULT interval '1 hour')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM rate_limit_buckets
   WHERE reset_at < now() - p_older_than;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION prune_rate_limit_buckets(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_rate_limit_buckets(interval) TO clothmarket;
