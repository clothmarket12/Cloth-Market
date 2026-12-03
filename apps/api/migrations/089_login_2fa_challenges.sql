-- 089_login_2fa_challenges.sql
-- SYS5-API-002: persist EMAIL-based login-2FA challenges (FR-AUTH-LOGIN) to
-- Postgres so the challenge survives restarts and is shared across instances.
-- The in-memory map in AuthService stays as the no-DataSource fast path; when
-- a DataSource is attached this table is the authoritative store.
-- Stores ONLY the salted SHA-256 code hash (never the raw 6-digit code), the
-- issuing user/tenant/role, the attempt counter and the expiry. Same pattern
-- as otp_challenges (migration 023): no RLS (the challenge_id is an
-- unguessable UUID secret and the payload is hashed), narrow CRUD grants to
-- the clothmarket role (inherited by the runtime clothmarket_app role).
CREATE TABLE IF NOT EXISTS login_2fa_challenges (
  challenge_id uuid PRIMARY KEY,
  code_hash text NOT NULL,
  salt text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phone varchar(20) NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON login_2fa_challenges TO clothmarket;
