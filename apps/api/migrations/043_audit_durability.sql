-- migrate: expand-contract-exempt 043 creates audit_pending_flush_idx on the brand-new audit_pending table (zero rows at creation), so a plain CREATE INDEX holds no meaningful lock.
-- 043_audit_durability.sql
-- DEV-013: durable audit persistence (renumbered from 042 to avoid
-- colliding with 042_tenant_composite_fks.sql).

CREATE TABLE audit_pending (
  id bigserial PRIMARY KEY,
  actor uuid NULL,
  tenant_id uuid NULL,
  action text NOT NULL,
  resource text NOT NULL,
  before jsonb,
  after jsonb,
  reason text,
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_pending_flush_idx
  ON audit_pending (next_attempt_at)
  WHERE attempts < 8;

ALTER TABLE audit_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_pending FORCE ROW LEVEL SECURITY;
-- No policies: app-role access is via the SECURITY DEFINER functions below only.

-- Enqueue: called by AuditService as the durable fallback after a failed
-- direct INSERT (on a fresh runner — never inside the caller's transaction).
CREATE OR REPLACE FUNCTION audit_pending_enqueue(
  p_actor uuid, p_tenant uuid, p_action text, p_resource text,
  p_before jsonb, p_after jsonb, p_reason text
)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO audit_pending (actor, tenant_id, action, resource, before, after, reason)
  VALUES (p_actor, p_tenant, p_action, p_resource, p_before, p_after, p_reason)
  RETURNING id;
$$;

-- Claim: atomically take the oldest due rows and push next_attempt_at with
-- exponential backoff (5s * 2^attempts, capped at 10 min). A claimed row is
-- protected from concurrent flushers (SKIP LOCKED) AND from re-claim after a
-- crash: if the flusher dies before delivering, the row becomes claimable
-- again once the pushed deadline elapses (no separate 'processing' status or
-- stale-requeue sweep needed). attempts counts claims; a row claimed when its
-- attempts were 7 returns attempts = 8 (its final delivery attempt) and is
-- excluded from future claims afterwards.
CREATE OR REPLACE FUNCTION audit_pending_claim_batch(p_batch int)
RETURNS TABLE(id bigint, attempts int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
    UPDATE audit_pending p
       SET attempts = p.attempts + 1,
           next_attempt_at = now() + make_interval(secs => LEAST(600, 5 * power(2, LEAST(p.attempts, 7))))
     WHERE p.id IN (
       SELECT a.id
         FROM audit_pending a
        WHERE a.attempts < 8 AND a.next_attempt_at <= now()
        ORDER BY a.id
        FOR UPDATE SKIP LOCKED
        LIMIT p_batch
     )
     RETURNING p.id, p.attempts;
END;
$$;

-- Deliver: move one pending row into audit_log in a single atomic statement
-- (data-modifying CTE) so a crash between insert and delete can never
-- duplicate the row. Preserves the event's created_at for chronological
-- ordering next to direct inserts. Returns no rows when already flushed.
CREATE OR REPLACE FUNCTION audit_pending_flush_one(p_id bigint)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH moved AS (
    DELETE FROM audit_pending
     WHERE id = p_id
     RETURNING actor, tenant_id, action, resource, before, after, reason, created_at
  )
  INSERT INTO audit_log (actor, tenant_id, action, resource, before, after, reason, created_at)
  SELECT actor, tenant_id, action, resource, before, after, reason, created_at
    FROM moved
  RETURNING true;
$$;

-- Terminal: after the final delivery attempt fails, record the error and pin
-- attempts at 8 so the row stops being claimed and audit_pending_stuck()
-- surfaces it for manual reconciliation.
CREATE OR REPLACE FUNCTION audit_pending_mark_failed(p_id bigint, p_error text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE audit_pending
     SET attempts = 8,
         last_error = left(coalesce(p_error, ''), 2000)
   WHERE id = p_id;
  RETURN FOUND;
END;
$$;

-- Health signal: terminal rows (attempts >= 8) plus rows whose next attempt
-- has been due for more than p_older_than_minutes (flusher dead or starved).
CREATE OR REPLACE FUNCTION audit_pending_stuck(p_older_than_minutes int)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::bigint
    FROM audit_pending
   WHERE attempts >= 8
      OR next_attempt_at < now() - make_interval(mins => p_older_than_minutes);
$$;

REVOKE ALL ON FUNCTION audit_pending_enqueue(uuid, uuid, text, text, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_pending_claim_batch(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_pending_flush_one(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_pending_mark_failed(bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_pending_stuck(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_pending_enqueue(uuid, uuid, text, text, jsonb, jsonb, text) TO clothmarket;
GRANT EXECUTE ON FUNCTION audit_pending_claim_batch(int) TO clothmarket;
GRANT EXECUTE ON FUNCTION audit_pending_flush_one(bigint) TO clothmarket;
GRANT EXECUTE ON FUNCTION audit_pending_mark_failed(bigint, text) TO clothmarket;
GRANT EXECUTE ON FUNCTION audit_pending_stuck(int) TO clothmarket;