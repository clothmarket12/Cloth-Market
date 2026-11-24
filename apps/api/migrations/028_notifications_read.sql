-- 028_notifications_read.sql
-- E12 notifications core: read lifecycle for the in-app inbox.
--   read_at marks when the recipient saw the notification (NULL = unread).
--   A partial index keeps per-tenant unread listing and unread-count queries
--   cheap; it only covers unread rows so read-heavy tenants stay small.
--
-- Idempotent: safe to re-run (IF NOT EXISTS on both objects).

-- 1. Read lifecycle column (E12 / FR-NTF-004)
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;

-- 2. Partial index: unread rows only, ordered for the inbox feed
CREATE INDEX IF NOT EXISTS notifications_tenant_unread_idx
  ON notifications (tenant_id, created_at DESC)
  WHERE read_at IS NULL;
