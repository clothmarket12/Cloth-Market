-- ClothHub RLS policies for the Laravel starter schema.
-- Run only on a disposable development database after migrations and before app-role tests.
-- Context is transaction-local: ResolveTenantContext wraps each protected API request in a DB transaction.
-- This is compatible with transaction pooling only when all protected SQL runs in that transaction.
-- Runtime role must be NOINHERIT/NOSUPERUSER/NOBYPASSRLS and must not own the tables.
-- Global identity (users, password_reset_tokens, personal_access_tokens) and framework tables are not tenant data.

BEGIN;

ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_memberships_user_read ON tenant_memberships;
CREATE POLICY tenant_memberships_user_read ON tenant_memberships
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenants_member_read ON tenants;
CREATE POLICY tenants_member_read ON tenants
  FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM tenant_memberships tm
    WHERE tm.tenant_id = tenants.id
      AND tm.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
      AND tm.status = 'active'
  ));

DO $$
DECLARE
  table_name text;
  tenant_tables text[] := ARRAY[
    'branches', 'devices', 'products', 'product_variants', 'product_media',
    'product_reviews', 'membership_branch_access', 'legal_entities', 'stock_locations', 'inventory_balances',
    'offline_stock_quota_leases', 'offline_stock_quota_lease_lines', 'sync_commands', 'outbox_messages', 'idempotency_keys',
    'product_categories', 'product_brands', 'product_collections', 'product_attribute_definitions',
    'product_variant_attribute_values', 'product_localizations', 'product_size_charts', 'product_size_chart_rows',
    'price_books', 'price_book_entries', 'product_barcodes', 'barcode_print_templates', 'product_channel_listings'
  ];
BEGIN
  FOREACH table_name IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_scope ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = NULLIF(current_setting(%L, true), %L)::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(%L, true), %L)::uuid)',
      table_name, 'app.tenant_id', '', 'app.tenant_id', ''
    );
  END LOOP;
END $$;

COMMIT;

-- System/queue workers must not be granted an implicit cross-tenant bypass here.
-- Process tenant outbox messages by setting app.tenant_id in a per-tenant transaction.
-- If system-wide events are later required, place them in a separate system_outbox table
-- with a narrowly scoped worker policy and separate role; do not use NULL tenant_id.
