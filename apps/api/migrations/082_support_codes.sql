-- SYS3-API-002: durable one-time support-session codes (multi-instance safe).
-- The in-process Map previously assumed a single API instance, which breaks
-- under the multi-instance topology .env.production.example sizes DB_POOL_MAX
-- for. A code minted on instance A must be exchangeable on instance B.
--
-- The code is stored only as a sha256 digest (same hashing the in-memory Map
-- key used); the scoped JWT is the short-lived bearer returned on exchange and
-- lives only as long as the row (pruned on expiry). Exchange consumes
-- atomically via DELETE ... RETURNING so a code can never be redeemed twice,
-- including across instances. This table is platform-admin scoped (like
-- refresh_sessions / elevation_tokens), NOT tenant-scoped, so it carries no
-- RLS policy and no app.tenant_id predicate.
CREATE TABLE IF NOT EXISTS support_codes (
  code_hash text PRIMARY KEY,
  tenant_id uuid NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id text NULL,
  reason text NULL,
  scoped_token text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON support_codes TO clothmarket;
