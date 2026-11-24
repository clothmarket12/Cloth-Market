-- 019: Postgres-backed outbox for async notification / webhook delivery.
-- Replaces the legacy 001 outbox_events table (bigserial id + enum status,
-- unused since workers were deferred). The worker runs in-process but must
-- see events across ALL tenants, so claim/update paths are SECURITY DEFINER
-- functions (RLS is fail-closed for the app role) — same hardening pattern as
-- migration 018. Redis/BullMQ can replace this later without changing the
-- enqueue contract.

-- Non-destructive migration from 001 legacy outbox_events schema (if present)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'outbox_events' AND column_name = 'aggregate_type'
  ) THEN
    DROP INDEX IF EXISTS outbox_pending_idx;
    ALTER TABLE outbox_events
      DROP COLUMN aggregate_type,
      DROP COLUMN aggregate_id,
      DROP COLUMN event_type,
      ALTER COLUMN id DROP DEFAULT,
      ALTER COLUMN id TYPE uuid USING gen_random_uuid(),
      ALTER COLUMN id SET DEFAULT gen_random_uuid(),
      ALTER COLUMN status DROP DEFAULT,
      ALTER COLUMN status TYPE text USING status::text,
      ALTER COLUMN status SET DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS tenant_id uuid NULL,
      ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'notification' CHECK (kind IN ('notification', 'webhook')),
      ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS last_error text NULL,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE outbox_events ALTER COLUMN kind DROP DEFAULT;
    ALTER TABLE outbox_events DROP CONSTRAINT IF EXISTS outbox_events_status_check;
    ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_status_check CHECK (status IN ('pending', 'processing', 'done', 'failed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NULL,
  kind text NOT NULL CHECK (kind IN ('notification', 'webhook')),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbox_events_pending_idx
  ON outbox_events (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

-- Enqueue path stays in the request transaction and must be tenant-scoped:
-- same policy shape as `notifications`.
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS outbox_events_tenant_scope ON outbox_events;
CREATE POLICY outbox_events_tenant_scope ON outbox_events
  FOR ALL
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Worker claim: atomically take the oldest pending rows (SKIP LOCKED so
-- concurrent workers don't double-claim) and mark them processing.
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
      WHERE o.status = 'pending' AND o.next_attempt_at <= now()
      ORDER BY o.created_at
      LIMIT p_batch
      FOR UPDATE SKIP LOCKED
    )
    RETURNING e.id, e.tenant_id, e.kind, e.payload, e.attempts;
END;
$$;

-- Crash recovery: rows stuck in 'processing' (worker died mid-delivery)
-- return to 'pending' after the grace period. At-least-once delivery.
CREATE OR REPLACE FUNCTION outbox_requeue_stale(p_older_than_seconds int)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n int;
BEGIN
  UPDATE outbox_events
  SET status = 'pending', updated_at = now()
  WHERE status = 'processing'
    AND updated_at < now() - make_interval(secs => p_older_than_seconds);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION outbox_mark_done(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events SET status = 'done', last_error = NULL, updated_at = now()
  WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION outbox_mark_failed(p_id uuid, p_error text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE outbox_events
  SET status = 'failed', last_error = p_error, updated_at = now()
  WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION outbox_claim_batch(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION outbox_requeue_stale(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION outbox_mark_done(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION outbox_mark_failed(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_claim_batch(int) TO clothmarket;
GRANT EXECUTE ON FUNCTION outbox_requeue_stale(int) TO clothmarket;
GRANT EXECUTE ON FUNCTION outbox_mark_done(uuid) TO clothmarket;
GRANT EXECUTE ON FUNCTION outbox_mark_failed(uuid, text) TO clothmarket;

-- Enqueue (request path) is a direct app-role INSERT under the RLS policy;
-- the table is recreated here so re-grant DML explicitly.
GRANT INSERT, SELECT, UPDATE ON outbox_events TO clothmarket;
