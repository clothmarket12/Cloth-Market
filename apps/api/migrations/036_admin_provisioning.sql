-- 036_admin_provisioning.sql
-- DB-001 / adm-01: platform admins are no longer seeded by migrations (the
-- 023 seed INSERT was removed). This migration:
--   1. demotes and blocks the legacy seeded admin (+923000000000) ONLY when
--      it has no active totp_secret (environments whose operators already
--      enrolled TOTP on the seed keep it as the platform admin - no
--      lockout), and revokes its live refresh sessions;
--   2. enforces forced 2FA enrollment (FR-AUTH-007): every platform admin
--      must have an active or pending TOTP secret. Admins are provisioned
--      out-of-band via scripts/admin.ts (PLATFORM_ADMIN_PHONES).

WITH demoted AS (
  UPDATE users
     SET is_platform_admin = false,
         status = 'blocked',
         updated_at = now()
   WHERE (phone = '+923000000000' OR normalize_pk_phone(phone) = '03000000000')
     AND is_platform_admin = true
     AND totp_secret IS NULL
   RETURNING id
)
UPDATE refresh_sessions rs
   SET revoked_at = now()
  FROM demoted d
 WHERE rs.user_id = d.id
   AND rs.revoked_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'users_platform_admin_requires_totp'
       AND conrelid = 'users'::regclass
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_platform_admin_requires_totp
      CHECK (NOT is_platform_admin OR totp_secret IS NOT NULL OR pending_totp_secret IS NOT NULL);
  END IF;
END
$$;
