-- 066_outbox_retry_status_guard.sql
-- adm-18 (Phase 6 item 6.47): outbox_retry must only requeue FAILED events.
-- Retrying a 'pending' (in-flight) or 'published' (already delivered) event
-- resets attempts/next_attempt_at and can duplicate delivery. The outbox_status
-- enum is ('pending','published','failed') — there is no 'dead' status to remove
-- (the audit's 'dead' reference predates the enum's current shape).
--
-- Expand-only: CREATE OR REPLACE the SECURITY DEFINER helper with the guard.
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
   WHERE id = p_id AND status = 'failed';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION outbox_retry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_retry(uuid) TO clothmarket;
