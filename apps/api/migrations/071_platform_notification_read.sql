-- 071_platform_notification_read.sql
-- SEC-013 (Phase 6 item 6.41): outbox_events payloads no longer carry the
-- notification recipient/template/body (PII) — only {notificationId,
-- tenantId, lang}. The outbox worker re-reads the row at dispatch time.
-- Platform-wide rows (tenant_id IS NULL) are invisible under RLS, so they
-- need a SECURITY DEFINER read helper (mirrors platform_create_notification
-- / platform_update_notification_status from 027).

CREATE OR REPLACE FUNCTION platform_read_notification(p_id uuid)
RETURNS TABLE (
  tenant_id uuid,
  channel notification_channel,
  template text,
  recipient text,
  payload jsonb
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT n.tenant_id, n.channel, n.template, n.recipient, n.payload
    FROM notifications n
   WHERE n.id = p_id AND n.tenant_id IS NULL;
$$;

REVOKE ALL ON FUNCTION platform_read_notification(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_read_notification(uuid) TO clothmarket;
