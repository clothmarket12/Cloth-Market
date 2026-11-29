-- 058_retention_prune.sql
-- DB-019 (Phase 4 item 4.21): retention for the append-only/queue tables.
-- Pruning existed only for auth artefacts (025, 027). Windows: SRS §7.3
-- (audit 2y, notification delivery logs 12m) + DB-019 (outbox done 7d /
-- failed 90d on updated_at). SECURITY DEFINER: the app role has no DELETE
-- grants on outbox_events (013/019) or audit_log (013); notifications is
-- covered by FORCE RLS + definer (013 does grant DELETE there).
CREATE OR REPLACE FUNCTION prune_outbox_events(
  p_done_older_than interval DEFAULT interval '7 days',
  p_failed_older_than interval DEFAULT interval '90 days'
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  total int := 0;
  n int;
BEGIN
  LOOP
    DELETE FROM outbox_events
    WHERE id IN (
      SELECT id FROM outbox_events
      WHERE status = 'done' AND updated_at < now() - p_done_older_than
      LIMIT 1000
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  LOOP
    DELETE FROM outbox_events
    WHERE id IN (
      SELECT id FROM outbox_events
      WHERE status = 'failed' AND updated_at < now() - p_failed_older_than
      LIMIT 1000
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION prune_outbox_events(interval, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_outbox_events(interval, interval) TO clothmarket;

CREATE OR REPLACE FUNCTION prune_read_notifications(p_older_than interval DEFAULT interval '12 months')
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  total int := 0;
  n int;
BEGIN
  LOOP
    DELETE FROM notifications
    WHERE id IN (
      SELECT id FROM notifications
      WHERE read_at IS NOT NULL AND created_at < now() - p_older_than
      LIMIT 1000
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION prune_read_notifications(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_read_notifications(interval) TO clothmarket;

CREATE OR REPLACE FUNCTION prune_audit_log(p_older_than interval DEFAULT interval '2 years')
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  total int := 0;
  n int;
BEGIN
  LOOP
    DELETE FROM audit_log
    WHERE id IN (
      SELECT id FROM audit_log
      WHERE created_at < now() - p_older_than
      LIMIT 1000
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
    EXIT WHEN n = 0;
  END LOOP;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION prune_audit_log(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_audit_log(interval) TO clothmarket;
