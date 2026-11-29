-- 070_least_privilege_app_role.sql
-- Phase 6 item 6.20 (qa-04): dedicated least-privilege application role.
-- The CI/harness provisions `clothmarket_app` as the API's database login so
-- that migration 013's least-privilege grants and the FORCE RLS policies on
-- tenant tables actually constrain the application connection (superusers
-- bypass GRANT checks and row-level security).
--
-- The role carries no superuser attributes and inherits the
-- per-migration-maintained grants of the `clothmarket` role via membership
-- (GRANT clothmarket TO clothmarket_app), so there is no second grant set to
-- maintain.
--
-- Transactional (CREATE ROLE/GRANT are transactional) — applied by
-- migrate:super like every 013+ migration; no non-transactional header.
--
-- NO password is stored in SQL: the credential is set out-of-band by the CI
-- harness / operator via ALTER ROLE ... PASSWORD (never in the ledger).

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'clothmarket_app') THEN
    CREATE ROLE clothmarket_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT clothmarket TO clothmarket_app;
