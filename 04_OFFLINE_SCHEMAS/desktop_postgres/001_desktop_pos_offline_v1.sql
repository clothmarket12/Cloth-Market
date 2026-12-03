-- ClothHub Tauri desktop POS local PostgreSQL schema v1.0.
-- Bind PostgreSQL to loopback only. Use a dedicated local role and OS-protected credentials.
-- quantity_scaled = quantity * 10000; money uses integer minor units.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS local_device_context (
  singleton_id smallint PRIMARY KEY CHECK(singleton_id=1), tenant_id uuid NOT NULL, device_id uuid NOT NULL,
  branch_id uuid NOT NULL, register_id uuid, actor_user_id uuid NOT NULL, actor_membership_id uuid NOT NULL,
  currency_code char(3) NOT NULL, context_version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS local_schema_migrations (
  version integer PRIMARY KEY, applied_at timestamptz NOT NULL, checksum char(64) NOT NULL
);
CREATE TABLE IF NOT EXISTS local_products (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, name text NOT NULL, style_code text NOT NULL,
  product_status text NOT NULL, visibility text NOT NULL CHECK(visibility IN ('public','private')),
  payload_json jsonb NOT NULL, server_version bigint NOT NULL, cached_at timestamptz NOT NULL, UNIQUE(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS idx_local_products_tenant ON local_products(tenant_id,product_status,visibility);
CREATE TABLE IF NOT EXISTS local_variants (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, product_id uuid NOT NULL, sku text NOT NULL,
  size_code text, color_code text, payload_json jsonb NOT NULL, server_version bigint NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,sku), UNIQUE(tenant_id,product_id,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES local_products(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS local_stock_locations (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, branch_id uuid NOT NULL, location_code text NOT NULL,
  payload_json jsonb NOT NULL, UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id), UNIQUE(tenant_id,branch_id,location_code)
);
CREATE TABLE IF NOT EXISTS local_stock_quota_leases (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, device_id uuid NOT NULL, branch_id uuid NOT NULL,
  lease_version bigint NOT NULL, issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
  key_id text NOT NULL, lease_payload jsonb NOT NULL, signature text NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id), UNIQUE(tenant_id,device_id,lease_version), CHECK(expires_at>issued_at)
);
CREATE TABLE IF NOT EXISTS local_stock_quota_lease_lines (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, lease_id uuid NOT NULL, branch_id uuid NOT NULL,
  variant_id uuid NOT NULL, stock_location_id uuid NOT NULL,
  allocated_qty_scaled bigint NOT NULL CHECK(allocated_qty_scaled>=0),
  consumed_qty_scaled bigint NOT NULL DEFAULT 0 CHECK(consumed_qty_scaled>=0),
  released_qty_scaled bigint NOT NULL DEFAULT 0 CHECK(released_qty_scaled>=0),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,lease_id,variant_id,stock_location_id),
  FOREIGN KEY(tenant_id,branch_id,lease_id) REFERENCES local_stock_quota_leases(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,lease_id) REFERENCES local_stock_quota_leases(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,variant_id) REFERENCES local_variants(tenant_id,id),
  CHECK(consumed_qty_scaled+released_qty_scaled<=allocated_qty_scaled)
);
CREATE TABLE IF NOT EXISTS offline_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, device_id uuid NOT NULL, branch_id uuid NOT NULL,
  register_id uuid, actor_user_id uuid NOT NULL, actor_membership_id uuid NOT NULL,
  local_invoice_no text NOT NULL, status text NOT NULL CHECK(status IN ('draft','provisional','queued','synced','conflict','rejected')),
  currency_code char(3) NOT NULL, subtotal_minor bigint NOT NULL, discount_minor bigint NOT NULL DEFAULT 0,
  tax_minor bigint NOT NULL DEFAULT 0, total_minor bigint NOT NULL, pricing_snapshot_json jsonb NOT NULL,
  tax_snapshot_json jsonb NOT NULL, payload_version integer NOT NULL, created_at timestamptz NOT NULL,
  synced_at timestamptz, server_order_id uuid, UNIQUE(tenant_id,device_id,local_invoice_no), UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id)
);
CREATE TABLE IF NOT EXISTS offline_sale_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, branch_id uuid NOT NULL, sale_id uuid NOT NULL, variant_id uuid NOT NULL,
  quota_lease_id uuid NOT NULL, quota_lease_line_id uuid NOT NULL, stock_location_id uuid NOT NULL, quantity_scaled bigint NOT NULL CHECK(quantity_scaled>0),
  uom_code text NOT NULL, sku_snapshot text NOT NULL, product_snapshot_json jsonb NOT NULL,
  variant_snapshot_json jsonb NOT NULL, unit_price_minor bigint NOT NULL, discount_minor bigint NOT NULL DEFAULT 0,
  tax_minor bigint NOT NULL DEFAULT 0, line_total_minor bigint NOT NULL,
  price_snapshot_json jsonb NOT NULL, tax_snapshot_json jsonb NOT NULL,
  FOREIGN KEY(tenant_id,branch_id,sale_id) REFERENCES offline_sales(tenant_id,branch_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,branch_id,quota_lease_id) REFERENCES local_stock_quota_leases(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,quota_lease_line_id) REFERENCES local_stock_quota_lease_lines(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,variant_id) REFERENCES local_variants(tenant_id,id),
  FOREIGN KEY(tenant_id,quota_lease_id) REFERENCES local_stock_quota_leases(tenant_id,id),
  FOREIGN KEY(tenant_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS offline_sale_tenders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, sale_id uuid NOT NULL,
  tender_type text NOT NULL CHECK(tender_type IN ('cash')), amount_minor bigint NOT NULL CHECK(amount_minor>=0),
  currency_code char(3) NOT NULL, tender_status text NOT NULL CHECK(tender_status IN ('captured','voided')),
  created_at timestamptz NOT NULL, FOREIGN KEY(tenant_id,sale_id) REFERENCES offline_sales(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS sync_outbox (
  command_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, device_id uuid NOT NULL, sequence_no bigint NOT NULL CHECK(sequence_no>0),
  command_type text NOT NULL, payload_version integer NOT NULL, idempotency_key text NOT NULL, payload_json jsonb NOT NULL,
  payload_hash char(64) NOT NULL, key_id text NOT NULL, signature text NOT NULL, created_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','accepted','duplicate','rejected','conflict','review_required')),
  attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz, last_error text, server_result_json jsonb,
  UNIQUE(tenant_id,device_id,command_id), UNIQUE(tenant_id,device_id,sequence_no), UNIQUE(tenant_id,device_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_desktop_outbox_status ON sync_outbox(status,next_attempt_at,sequence_no);
CREATE TABLE IF NOT EXISTS sync_batches (
  batch_id uuid PRIMARY KEY, tenant_id uuid NOT NULL, device_id uuid NOT NULL, first_sequence bigint NOT NULL,
  last_sequence bigint NOT NULL, request_hash char(64) NOT NULL, signature text NOT NULL,
  status text NOT NULL, acknowledgement_json jsonb, created_at timestamptz NOT NULL, acknowledged_at timestamptz,
  CHECK(last_sequence>=first_sequence), UNIQUE(tenant_id,device_id,request_hash)
);
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, device_id uuid NOT NULL, command_id uuid NOT NULL,
  conflict_code text NOT NULL, evidence_json jsonb NOT NULL, resolution_status text NOT NULL DEFAULT 'open',
  resolved_by uuid, resolved_at timestamptz, created_at timestamptz, UNIQUE(tenant_id,command_id),
  FOREIGN KEY(tenant_id,device_id,command_id) REFERENCES sync_outbox(tenant_id,device_id,command_id)
);
CREATE TABLE IF NOT EXISTS sync_state (
  singleton_id smallint PRIMARY KEY CHECK(singleton_id=1), tenant_id uuid NOT NULL, device_id uuid NOT NULL,
  last_server_cursor text, last_successful_sync_at timestamptz, next_sequence_no bigint NOT NULL DEFAULT 1,
  local_schema_version integer NOT NULL, protocol_version text NOT NULL
);
CREATE TABLE IF NOT EXISTS receipt_print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, sale_id uuid NOT NULL, printer_id text,
  receipt_payload_json jsonb NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','printing','printed','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL, printed_at timestamptz,
  FOREIGN KEY(tenant_id,sale_id) REFERENCES offline_sales(tenant_id,id)
);
