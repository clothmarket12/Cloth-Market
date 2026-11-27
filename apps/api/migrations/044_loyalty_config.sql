-- 044_loyalty_config.sql
-- loy-02 (Phase 2 item 2.5): per-tenant loyalty economics. FR-CRM-005
-- requires configurable earn/redeem rates and point expiry; until now the
-- rates were hardcoded dev constants and points never expired.
--
-- Expand only: new nullable/constant-default columns (PG11+ metadata-only,
-- no table rewrite), and a NEW 6-arg overload of update_shop_settings. The
-- 5-arg overload from 023 stays untouched so older app instances keep
-- working during a rolling deploy.

-- Per-tenant config; '{}' means 'use the app-side defaults'. Validated on
-- write by admin.updateShopSettings (parseLoyaltyConfig), not by a DB CHECK,
-- mirroring tenants.settings.
ALTER TABLE tenants ADD COLUMN loyalty_config jsonb NOT NULL DEFAULT '{}';

-- Earn rows carry the points that can still expire (remaining) and their
-- expiry moment (expires_at). Redemption/clawback/expiry consume `remaining`
-- FIFO (soonest-expiring first). Legacy rows keep NULL remaining/expires_at,
-- so pre-existing points never expire and stay redeemable.
ALTER TABLE loyalty_ledger ADD COLUMN expires_at timestamptz;
ALTER TABLE loyalty_ledger ADD COLUMN remaining integer;

CREATE OR REPLACE FUNCTION update_shop_settings(
  p_tenant_id uuid,
  p_name text DEFAULT NULL,
  p_settings_patch jsonb DEFAULT NULL,
  p_tax_classes jsonb DEFAULT NULL,
  p_invoice_prefix text DEFAULT NULL,
  p_loyalty_config jsonb DEFAULT NULL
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
     SET name = COALESCE(NULLIF(trim(p_name), ''), name),
         settings = CASE
           WHEN p_settings_patch IS NOT NULL THEN COALESCE(settings, '{}'::jsonb) || p_settings_patch
           ELSE settings
         END,
         tax_classes = COALESCE(p_tax_classes, tax_classes),
         invoice_prefix = COALESCE(NULLIF(trim(p_invoice_prefix), ''), invoice_prefix),
         loyalty_config = COALESCE(p_loyalty_config, loyalty_config),
         updated_at = now()
   WHERE id = p_tenant_id AND deleted_at IS NULL
   RETURNING * INTO v_tenant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND';
  END IF;

  RETURN jsonb_build_object(
    'id', v_tenant.id::text,
    'slug', v_tenant.slug,
    'name', v_tenant.name,
    'status', v_tenant.status::text,
    'settings', v_tenant.settings,
    'tax_classes', v_tenant.tax_classes,
    'invoice_prefix', v_tenant.invoice_prefix,
    'loyalty_config', v_tenant.loyalty_config
  );
END;
$$;
REVOKE ALL ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text, jsonb) TO clothmarket;
