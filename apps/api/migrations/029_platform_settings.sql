-- 029_platform_settings.sql
-- E14 admin: platform-level key/value settings store (masked secrets).
-- Platform table (no RLS) mutated only through the admin-gated endpoints in
-- apps/api/src/modules/admin. DDL must run on the superuser connection
-- (PG_SUPER_URL) so the table is owned by the DDL role; the application role
-- receives narrow DML grants below (same style as 004_grants.sql).
--
-- Idempotent: safe to re-run (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS platform_settings (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9._-]{1,64}$'),
  value text NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON platform_settings TO clothmarket;
