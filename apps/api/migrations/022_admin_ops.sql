-- 022: Admin ops — suspension reasons + outbox stuck detection.

-- Replace the 2-arg lifecycle function with one that records a suspension
-- reason in tenant settings (and clears it on approve/reactivate).
DROP FUNCTION IF EXISTS admin_set_shop_status(uuid, shop_status);

CREATE OR REPLACE FUNCTION admin_set_shop_status(
  p_id uuid, p_status shop_status, p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant tenants%ROWTYPE;
BEGIN
  UPDATE tenants
  SET status = p_status,
      settings = CASE
        WHEN p_status = 'suspended' AND p_reason IS NOT NULL
          THEN jsonb_set(settings, '{suspended_reason}', to_jsonb(p_reason), true)
        WHEN p_status <> 'suspended'
          THEN settings - 'suspended_reason'
        ELSE settings
      END,
      updated_at = now()
  WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;
  SELECT * INTO v_tenant FROM tenants WHERE id = p_id;
  RETURN jsonb_build_object(
    'id', v_tenant.id::text,
    'slug', v_tenant.slug,
    'name', v_tenant.name,
    'city', NULLIF(v_tenant.settings->>'city', ''),
    'status', v_tenant.status::text,
    'suspended_reason', NULLIF(v_tenant.settings->>'suspended_reason', ''),
    'created_at', v_tenant.created_at::text
  );
END;
$$;

REVOKE ALL ON FUNCTION admin_set_shop_status(uuid, shop_status, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_set_shop_status(uuid, shop_status, text) TO clothmarket;

-- Outbox observability: count events stuck in 'processing' past the grace
-- period (worker died mid-delivery and the requeue sweep hasn't recovered).
CREATE OR REPLACE FUNCTION outbox_stuck(p_older_than_minutes int)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT count(*)::bigint
  FROM outbox_events
  WHERE status = 'processing'
    AND updated_at < now() - make_interval(mins => p_older_than_minutes);
$$;

REVOKE ALL ON FUNCTION outbox_stuck(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_stuck(int) TO clothmarket;
