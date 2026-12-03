-- Transaction-local RLS baseline for the full ClothHub reference schema.
-- Apply AFTER clothhub_supabase_reference_schema_v3_5.sql and semantic constraint overlay.
-- User identity setting is installed first by Laravel after Sanctum authentication.
-- Tenant setting is installed only after active membership and tenant status checks.
BEGIN;
ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS membership_self_read ON tenant_memberships;
CREATE POLICY membership_self_read ON tenant_memberships FOR SELECT
  USING (global_identity_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self_member_read ON tenants;
CREATE POLICY tenant_self_member_read ON tenants FOR SELECT USING (
  EXISTS (SELECT 1 FROM tenant_memberships tm WHERE tm.tenant_id=tenants.id
    AND tm.global_identity_id=NULLIF(current_setting('app.user_id',true),'')::uuid
    AND tm.membership_status='active')
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'legal_entities','branches','brands','registers','stock_locations','devices','categories','products',
    'product_variants','product_barcodes','product_media','channel_publications','product_reviews',
    'review_sentiment_analyses','stock_balances','stock_movements','offline_quota_leases',
    'offline_quota_lease_lines','sales','sale_lines','sale_tenders','offline_sync_batches',
    'offline_commands','sync_conflicts','chart_accounts','fiscal_periods','journals','journal_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_scope ON %I',t);
    IF t = 'products' THEN EXECUTE 'DROP POLICY IF EXISTS products_tenant_scope ON products'; END IF;
    IF t = 'product_variants' THEN EXECUTE 'DROP POLICY IF EXISTS variants_tenant_scope ON product_variants'; END IF;
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = NULLIF(current_setting(%L,true),%L)::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(%L,true),%L)::uuid)',t,'app.tenant_id','','app.tenant_id','');
  END LOOP;
END $$;
COMMIT;
-- Add every new tenant-owned table here before its API route is enabled.
-- No global worker bypass is created. A worker must use a dedicated, reviewed job role and explicit per-tenant context.
