-- 065_tenant_bind_update_shop_settings.sql
-- DB-016 (Phase 6 item 6.32): update_shop_settings is SECURITY DEFINER and
-- takes an arbitrary p_tenant_id, so a tenant-scoped caller that ever reached
-- it could write another tenant's row. Add a tenant-context guard: when the
-- app.tenant_id GUC is set (tenant-scoped paths set it via tx-context), the
-- function may only update that tenant. The platform-admin path (admin.service
-- updateShopSettings) leaves the GUC empty and is unaffected.
--
-- Expand-only: CREATE OR REPLACE both overloads (5-arg from 023, 6-arg from
-- 044). No table/DTO change, no down migration.

CREATE OR REPLACE FUNCTION update_shop_settings(
  p_tenant_id uuid,
  p_name text DEFAULT NULL,
  p_settings_patch jsonb DEFAULT NULL,
  p_tax_classes jsonb DEFAULT NULL,
  p_invoice_prefix text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ctx text;
  v_tenant tenants%ROWTYPE;
BEGIN
  v_ctx := current_setting('app.tenant_id', true);
  IF v_ctx IS NOT NULL AND v_ctx <> '' AND v_ctx <> p_tenant_id::text THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: update_shop_settings tenant_id does not match app.tenant_id context';
  END IF;

  UPDATE tenants
     SET name = COALESCE(NULLIF(trim(p_name), ''), name),
         settings = CASE
           WHEN p_settings_patch IS NOT NULL THEN COALESCE(settings, '{}'::jsonb) || p_settings_patch
           ELSE settings
         END,
         tax_classes = COALESCE(p_tax_classes, tax_classes),
         invoice_prefix = COALESCE(NULLIF(trim(p_invoice_prefix), ''), invoice_prefix),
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
    'invoice_prefix', v_tenant.invoice_prefix
  );
END;
$$;
REVOKE ALL ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_shop_settings(uuid, text, jsonb, jsonb, text) TO clothmarket;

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
  v_ctx text;
  v_tenant tenants%ROWTYPE;
BEGIN
  v_ctx := current_setting('app.tenant_id', true);
  IF v_ctx IS NOT NULL AND v_ctx <> '' AND v_ctx <> p_tenant_id::text THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: update_shop_settings tenant_id does not match app.tenant_id context';
  END IF;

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
