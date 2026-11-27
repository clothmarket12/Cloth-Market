-- migrate: non-transactional
-- 047_reports_dispute_dedupe.sql
-- DB-017 (Phase 2 item 2.26): database-enforced "one open dispute per
-- order + reporter". The storefront's SELECT-then-INSERT dedupe raced, so
-- two concurrent submits could both pass the SELECT and insert duplicate
-- open disputes; storefront.service.ts now maps the resulting 23505 to
-- DISPUTE_EXISTS (409).
--
-- Deviation from the DB-017 recommendation: the index adds tenant_id.
-- reports.target_id stores the order NUMBER, and orders.number is only
-- UNIQUE (tenant_id, number) (001_initial_schema.sql), so two tenants can
-- share a number; without tenant_id the recommended index would falsely
-- block the second tenant's dispute. Disputes always carry the owning
-- order's tenant_id (storefront.service.ts createDispute).
--
-- Expand/contract (DB-012): index built CONCURRENTLY, and the file is
-- marked non-transactional so CONCURRENTLY can run outside a transaction.
-- Every statement is idempotent: the UPDATE collapses to a no-op once no
-- duplicates remain, and the index uses IF NOT EXISTS.

-- NOTE on execution: the migrate runner splits this file into individual
-- statements and runs each in its own autocommit batch (splitSqlStatements
-- in scripts/migrate.ts). Postgres would otherwise wrap the multi-statement
-- batch in one implicit transaction and CREATE INDEX CONCURRENTLY would
-- fail with 25001.
--
-- 1. Collapse any duplicates the race already produced (keep the earliest
-- open dispute; auto-dismiss the rest with an explicit resolution note).
-- Uses the exact key of the unique index below.
UPDATE reports r
   SET status = 'dismissed',
       resolution = 'Auto-dismissed duplicate of an earlier open dispute (047_reports_dispute_dedupe)',
       resolved_at = now()
  FROM (
    SELECT id,
           row_number() OVER (
             PARTITION BY tenant_id, target_type, target_id,
                          COALESCE(reporter_user_id, '00000000-0000-0000-0000-000000000000'::uuid)
             ORDER BY created_at ASC, id ASC
           ) AS rn
      FROM reports
     WHERE kind = 'dispute' AND status = 'open'
  ) dup
 WHERE dup.id = r.id AND dup.rn > 1;

-- 2. The atomic guarantee itself. Anonymous reporter rows (NULL
-- reporter_user_id) coalesce onto the zero UUID, exactly matching the
-- service's `reporter_user_id IS NOT DISTINCT FROM $n` semantics.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS reports_one_open_dispute_uniq
  ON reports (tenant_id, target_type, target_id,
              COALESCE(reporter_user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE kind = 'dispute' AND status = 'open';

-- 3. Validity assertion: a concurrent duplicate inserted between the UPDATE
-- and the CREATE (old racy code still live during rollout) makes CREATE fail
-- with 23505 and leaves an INVALID index behind; IF NOT EXISTS would then
-- silently skip it on re-run and the ledger would record success with no
-- guarantee. Raising unless the index is absent-or-valid makes that state
-- loud. Recovery: DROP INDEX CONCURRENTLY IF EXISTS
-- reports_one_open_dispute_uniq; delete the 047 row from schema_migrations;
-- re-run migrate:super.
DO $$
DECLARE
  v_valid boolean;
BEGIN
  SELECT indisvalid INTO v_valid
    FROM pg_index
   WHERE indexrelid = to_regclass('public.reports_one_open_dispute_uniq');
  IF v_valid IS NOT NULL AND v_valid = false THEN
    RAISE EXCEPTION 'reports_one_open_dispute_uniq exists but is INVALID (a duplicate was inserted during the build window); DROP INDEX CONCURRENTLY and re-run';
  END IF;
END;
$$;
