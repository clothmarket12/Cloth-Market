-- AUD-C5-003: out-of-band TOTP resets need an IN-BAND signal so a still-
-- valid access token (access JWTs are stateless, no revocation) cannot
-- overwrite the operator's one-time pending secret before the account
-- owner verifies it. The reset tool stamps totp_reset_at; enroll2fa
-- refuses to replace a pending secret while the stamp is fresh, and the
-- stamp is cleared when the pending secret is promoted.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_reset_at timestamptz;
