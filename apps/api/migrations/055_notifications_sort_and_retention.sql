-- migrate: non-transactional
-- 055_notifications_sort_and_retention.sql
-- PERF-016 (Phase 4 item 4.13): inbox ORDER BY COALESCE(sent_at, created_at)
-- matched no index; nothing deleted notifications. Decision: expression
-- index (a generated STORED sort_at column would rewrite the table under
-- ACCESS EXCLUSIVE, violating DB-012); retention windows: read >= 90 days,
-- any >= 365 days (DB-019), defaults overridable:
--   SELECT prune_notifications('30 days', '180 days');

-- 1. Index matching the inbox ORDER BY exactly (tenant filter, then DESC).
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_tenant_sort_idx
  ON notifications (tenant_id, (COALESCE(sent_at, created_at)) DESC);

-- 2. Loudness check (047 pattern): a failed concurrent build leaves an
-- INVALID index that IF NOT EXISTS would silently skip on re-run.
DO $$
DECLARE
  v_valid boolean;
BEGIN
  SELECT indisvalid INTO v_valid
    FROM pg_index
   WHERE indexrelid = to_regclass('public.notifications_tenant_sort_idx');
  IF v_valid IS NOT NULL AND v_valid = false THEN
    RAISE EXCEPTION 'notifications_tenant_sort_idx exists but is INVALID; DROP INDEX CONCURRENTLY and re-run migrate:super';
  END IF;
END;
$$;

-- 3. Retention: SECURITY DEFINER so the pass also covers rows the app role
-- cannot reach through RLS; the app role has DELETE on notifications (013)
-- but the platform-wide pass still needs definer semantics for tenant-null
-- rows. Batched deletes only lock the rows they delete, so concurrent
-- checkout inserts are never blocked; the whole SELECT prune_notifications()
-- call runs in ONE transaction (no commit per batch) — acceptable at inbox
-- volumes, and the escape hatch if it ever matters is a PROCEDURE with
-- COMMIT per batch. The retention predicates are unindexed by design: the
-- LIMIT 5000 early-stop on a heap scan keeps per-batch scans cheap.
CREATE OR REPLACE FUNCTION prune_notifications(
  p_read_retention interval DEFAULT interval '90 days',
  p_max_age interval DEFAULT interval '365 days'
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted int := 0;
  v_batch int;
BEGIN
  LOOP
    DELETE FROM notifications
     WHERE id IN (
       SELECT id FROM notifications
        WHERE (read_at IS NOT NULL AND read_at < now() - p_read_retention)
           OR created_at < now() - p_max_age
        LIMIT 5000
     );
    GET DIAGNOSTICS v_batch = ROW_COUNT;
    EXIT WHEN v_batch = 0;
    v_deleted := v_deleted + v_batch;
    PERFORM pg_sleep(0.05);
  END LOOP;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION prune_notifications(interval, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_notifications(interval, interval) TO clothmarket;
