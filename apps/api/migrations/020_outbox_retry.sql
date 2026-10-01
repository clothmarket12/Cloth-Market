-- 020: Outbox retry semantics — delivery retries move off the worker's
-- critical path. A handler performs ONE attempt per claim; on failure the
-- worker re-queues the event via outbox_mark_retry with a backoff delay
-- (next_attempt_at), instead of blocking the poll loop with in-process
-- retry sleeps. claim_batch now caps attempts so dead receivers reach a
-- terminal 'failed' state instead of retrying forever.

-- Claim only events that still have attempts left (attempts was incremented
-- by the claim UPDATE, so an event claimed 8 times becomes terminal-failed).
CREATE OR REPLACE FUNCTION outbox_claim_batch(p_batch int)
RETURNS TABLE(id uuid, tenant_id uuid, kind text, payload jsonb, attempts int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
    UPDATE outbox_events e
    SET status = 'processing', attempts = e.attempts + 1, updated_at = now()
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

-- Re-queue a failed delivery attempt for a later claim (backoff).
CREATE OR REPLACE FUNCTION outbox_mark_retry(p_id uuid, p_delay_seconds int)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
  SET status = 'pending', next_attempt_at = now() + make_interval(secs => p_delay_seconds),
      updated_at = now()
  WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION outbox_claim_batch(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION outbox_mark_retry(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_claim_batch(int) TO clothmarket;
GRANT EXECUTE ON FUNCTION outbox_mark_retry(uuid, int) TO clothmarket;
