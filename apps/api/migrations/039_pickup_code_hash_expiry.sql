-- 039_pickup_code_hash_expiry.sql
-- shp-01 (Phase 1 item 1.21): store-pickup codes were plaintext and never
-- expired. This migration:
--   1. adds pickup_code_expires_at (the app issues codes with a 48h window);
--   2. hashes any existing PLAINTEXT codes in place (salted, deterministic)
--      so legacy rows stop exposing the raw 4-digit code;
--   3. expires already-issued plaintext codes immediately (their plaintext
--      is being replaced by a hash, so the old code value is unrecoverable
--      for the customer — reissue via POST /orders/:id/pickup-code).

ALTER TABLE shipments ADD COLUMN IF NOT EXISTS pickup_code_expires_at timestamptz;

-- Hash legacy plaintext codes in place: the app compares against
-- encode(digest('cm_pickup:' || <code>, 'sha256'), 'hex'), so pre-hash
-- rows must be transformed or they would never verify.
UPDATE shipments
   SET pickup_code = encode(digest('cm_pickup:' || pickup_code, 'sha256'), 'hex'),
       pickup_code_expires_at = now() - interval '1 second' -- old plaintext codes are void
 WHERE pickup_code IS NOT NULL
   AND pickup_code !~ '^[0-9a-f]{64}$';
