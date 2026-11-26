-- 037_outbox_terminal_fail.sql
-- DB-003: Outbox attempts accounting — give-up predicate vs claim filter.
--
-- Migration 033 moved attempt increments from outbox_claim_batch to
-- outbox_mark_retry (attempts now count FAILED attempts), but the worker's
-- give-up predicate was never re-derived: the claim filter (attempts < 8)
-- returns rows with attempts 0..7, so the worker's `event.attempts >= 8`
-- check was unreachable. The 8th failure therefore called outbox_mark_retry,
-- leaving the row at attempts = 8, status = 'pending' — permanently excluded
-- from future claims (attempts < 8 false) and never reaching 'failed'.
--
-- Fix:
--   1. outbox_mark_retry gains a terminal flip inside a SINGLE UPDATE: when
--      the increment reaches the cap the row becomes 'failed' instead of
--      'pending' (no app-side race, heals any stale worker predicate).
--   2. outbox_mark_failed counts the final failed attempt too, so a terminal
--      row consistently records 8 failed attempts.
--   3. Heal rows already stranded by the pre-fix accounting.
--
-- The worker (outbox.service.ts) gives up when event.attempts + 1 >= 8.

-- 1. Re-queue with a terminal flip when the retry budget is exhausted.
--    (All SET expressions in one UPDATE see the OLD row, so `attempts + 1`
--    in the CASE clauses equals the new attempts value.)
DROP FUNCTION IF EXISTS outbox_mark_retry(uuid, int);
CREATE FUNCTION outbox_mark_retry(p_id uuid, p_delay_seconds int, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
     SET attempts = attempts + 1,
         status = CASE WHEN attempts + 1 >= 8 THEN 'failed' ELSE 'pending' END,
         last_error = CASE WHEN attempts + 1 >= 8
                           THEN COALESCE(p_error, 'retry budget exhausted')
                           ELSE last_error END,
         next_attempt_at = CASE WHEN attempts + 1 >= 8
                                THEN next_attempt_at
                                ELSE now() + make_interval(secs => p_delay_seconds) END,
         updated_at = now()
   WHERE id = p_id;
END;
$$;
REVOKE ALL ON FUNCTION outbox_mark_retry(uuid, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_mark_retry(uuid, int, text) TO clothmarket;

-- 2. The terminal failure counts as an attempt too (attempts = failed
--    attempts per 033), capped so a double-mark can never exceed the budget.
CREATE OR REPLACE FUNCTION outbox_mark_failed(p_id uuid, p_error text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
     SET status = 'failed',
         attempts = LEAST(attempts + 1, 8),
         last_error = COALESCE(p_error, last_error),
         updated_at = now()
   WHERE id = p_id;
END;
$$;
REVOKE ALL ON FUNCTION outbox_mark_failed(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_mark_failed(uuid, text) TO clothmarket;

-- 3. Heal rows stranded by the pre-fix accounting: 'pending' with attempts
--    at/over the cap can never be claimed again, so they are terminal.
UPDATE outbox_events
   SET status = 'failed',
       last_error = COALESCE(last_error, 'retry budget exhausted'),
       updated_at = now()
 WHERE status = 'pending' AND attempts >= 8;
