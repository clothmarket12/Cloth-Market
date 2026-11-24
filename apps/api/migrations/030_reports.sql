-- 030_reports.sql
-- E14 (CM-076/CM-077): platform-wide dispute & moderation queue.
-- Platform table (no RLS — like users/platform_settings): writes and reads go
-- through admin-gated endpoints in apps/api/src/modules/admin, and the public
-- creation paths validate identity server-side. DDL must run on the superuser
-- connection (PG_SUPER_URL); the application role receives narrow DML grants
-- below (same style as 004_grants.sql / 029_platform_settings.sql).
--
-- Idempotent: safe to re-run.

-- report_status enum, guarded idempotently.
DO $$
BEGIN
  CREATE TYPE report_status AS ENUM ('open', 'resolved', 'dismissed');
EXCEPTION WHEN duplicate_object THEN
  NULL; -- type already exists
END $$;

CREATE TABLE IF NOT EXISTS reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),
  reporter_user_id uuid REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('dispute', 'content')),
  target_type text NOT NULL,
  target_id text NOT NULL,
  reason text NOT NULL,
  status report_status NOT NULL DEFAULT 'open',
  resolution text,
  resolved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS reports_status_idx ON reports (status, created_at DESC);

-- 013 revoked blanket grants, so the application role gets narrow DML here.
GRANT SELECT, INSERT, UPDATE ON reports TO clothmarket;
-- Explicit usage so the app role can cast text parameters to the enum type.
GRANT USAGE ON TYPE report_status TO clothmarket;

-- Content-report resolution helper: the storefront has no tenant context and
-- products are RLS-protected, so the tenant for a reported product resolves
-- through a SECURITY DEFINER function (same hardening pattern as 018).
CREATE OR REPLACE FUNCTION public_lookup_product_tenant(p_product_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id FROM products WHERE id = p_product_id LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public_lookup_product_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_lookup_product_tenant(uuid) TO clothmarket;
