-- ClothHub Flutter mobile POS offline schema v1.0 (SQLite).
-- quantity_scaled = quantity * 10000; money is integer minor units.
PRAGMA foreign_keys = ON;
PRAGMA user_version = 1;

CREATE TABLE IF NOT EXISTS local_device_context (
  singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1), tenant_id TEXT NOT NULL, device_id TEXT NOT NULL,
  branch_id TEXT NOT NULL, register_id TEXT, actor_user_id TEXT NOT NULL, actor_membership_id TEXT NOT NULL,
  currency_code TEXT NOT NULL CHECK(length(currency_code)=3), context_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS local_schema_migrations (
  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS local_products (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, style_code TEXT NOT NULL,
  product_status TEXT NOT NULL, visibility TEXT NOT NULL CHECK(visibility IN ('public','private')),
  payload_json TEXT NOT NULL, server_version INTEGER NOT NULL, cached_at TEXT NOT NULL,
  UNIQUE(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS idx_local_products_tenant ON local_products(tenant_id, product_status, visibility);
CREATE TABLE IF NOT EXISTS local_variants (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, product_id TEXT NOT NULL, sku TEXT NOT NULL,
  size_code TEXT, color_code TEXT, payload_json TEXT NOT NULL, server_version INTEGER NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,sku), UNIQUE(tenant_id,product_id,id),
  FOREIGN KEY(tenant_id,product_id) REFERENCES local_products(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS local_stock_locations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, branch_id TEXT NOT NULL, location_code TEXT NOT NULL,
  payload_json TEXT NOT NULL, UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id), UNIQUE(tenant_id,branch_id,location_code)
);
CREATE TABLE IF NOT EXISTS local_stock_quota_leases (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  lease_version INTEGER NOT NULL, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
  key_id TEXT NOT NULL, lease_payload TEXT NOT NULL, signature TEXT NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id), UNIQUE(tenant_id,device_id,lease_version), CHECK(expires_at > issued_at)
);
CREATE TABLE IF NOT EXISTS local_stock_quota_lease_lines (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, lease_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  variant_id TEXT NOT NULL, stock_location_id TEXT NOT NULL,
  allocated_qty_scaled INTEGER NOT NULL CHECK(allocated_qty_scaled>=0),
  consumed_qty_scaled INTEGER NOT NULL DEFAULT 0 CHECK(consumed_qty_scaled>=0),
  released_qty_scaled INTEGER NOT NULL DEFAULT 0 CHECK(released_qty_scaled>=0),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,lease_id,variant_id,stock_location_id),
  FOREIGN KEY(tenant_id,branch_id,lease_id) REFERENCES local_stock_quota_leases(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,lease_id) REFERENCES local_stock_quota_leases(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,variant_id) REFERENCES local_variants(tenant_id,id),
  CHECK(consumed_qty_scaled+released_qty_scaled<=allocated_qty_scaled)
);
CREATE TABLE IF NOT EXISTS offline_sales (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  register_id TEXT, actor_user_id TEXT NOT NULL, actor_membership_id TEXT NOT NULL,
  local_invoice_no TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','provisional','queued','synced','conflict','rejected')),
  currency_code TEXT NOT NULL, subtotal_minor INTEGER NOT NULL, discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0, total_minor INTEGER NOT NULL, pricing_snapshot_json TEXT NOT NULL,
  tax_snapshot_json TEXT NOT NULL, payload_version INTEGER NOT NULL, created_at TEXT NOT NULL,
  synced_at TEXT, server_order_id TEXT, UNIQUE(tenant_id,device_id,local_invoice_no), UNIQUE(tenant_id,id), UNIQUE(tenant_id,branch_id,id)
);
CREATE TABLE IF NOT EXISTS offline_sale_lines (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, branch_id TEXT NOT NULL, sale_id TEXT NOT NULL, variant_id TEXT NOT NULL,
  quota_lease_id TEXT NOT NULL, quota_lease_line_id TEXT NOT NULL, stock_location_id TEXT NOT NULL, quantity_scaled INTEGER NOT NULL CHECK(quantity_scaled>0),
  uom_code TEXT NOT NULL, sku_snapshot TEXT NOT NULL, product_snapshot_json TEXT NOT NULL,
  variant_snapshot_json TEXT NOT NULL, unit_price_minor INTEGER NOT NULL, discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0, line_total_minor INTEGER NOT NULL,
  price_snapshot_json TEXT NOT NULL, tax_snapshot_json TEXT NOT NULL,
  FOREIGN KEY(tenant_id,branch_id,sale_id) REFERENCES offline_sales(tenant_id,branch_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,branch_id,quota_lease_id) REFERENCES local_stock_quota_leases(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,quota_lease_line_id) REFERENCES local_stock_quota_lease_lines(tenant_id,id),
  FOREIGN KEY(tenant_id,branch_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,branch_id,id),
  FOREIGN KEY(tenant_id,variant_id) REFERENCES local_variants(tenant_id,id),
  FOREIGN KEY(tenant_id,quota_lease_id) REFERENCES local_stock_quota_leases(tenant_id,id),
  FOREIGN KEY(tenant_id,stock_location_id) REFERENCES local_stock_locations(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS offline_sale_tenders (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sale_id TEXT NOT NULL, tender_type TEXT NOT NULL CHECK(tender_type IN ('cash')),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0), currency_code TEXT NOT NULL,
  tender_status TEXT NOT NULL CHECK(tender_status IN ('captured','voided')), created_at TEXT NOT NULL,
  FOREIGN KEY(tenant_id,sale_id) REFERENCES offline_sales(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS sync_outbox (
  command_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, sequence_no INTEGER NOT NULL CHECK(sequence_no>0),
  command_type TEXT NOT NULL, payload_version INTEGER NOT NULL, idempotency_key TEXT NOT NULL,
  payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64), key_id TEXT NOT NULL,
  signature TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','sending','accepted','duplicate','rejected','conflict','review_required')),
  attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT, server_result_json TEXT,
  UNIQUE(tenant_id,device_id,command_id), UNIQUE(tenant_id,device_id,sequence_no), UNIQUE(tenant_id,device_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_mobile_outbox_status ON sync_outbox(status,next_attempt_at,sequence_no);
CREATE TABLE IF NOT EXISTS sync_batches (
  batch_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, first_sequence INTEGER NOT NULL,
  last_sequence INTEGER NOT NULL, request_hash TEXT NOT NULL, signature TEXT NOT NULL,
  status TEXT NOT NULL, acknowledgement_json TEXT, created_at TEXT NOT NULL, acknowledged_at TEXT,
  CHECK(last_sequence>=first_sequence), UNIQUE(tenant_id,device_id,request_hash)
);
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, device_id TEXT NOT NULL, command_id TEXT NOT NULL,
  conflict_code TEXT NOT NULL, evidence_json TEXT NOT NULL, resolution_status TEXT NOT NULL DEFAULT 'open',
  resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL, UNIQUE(tenant_id,command_id),
  FOREIGN KEY(tenant_id,device_id,command_id) REFERENCES sync_outbox(tenant_id,device_id,command_id)
);
CREATE TABLE IF NOT EXISTS sync_state (
  singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1), tenant_id TEXT NOT NULL, device_id TEXT NOT NULL,
  last_server_cursor TEXT, last_successful_sync_at TEXT, next_sequence_no INTEGER NOT NULL DEFAULT 1,
  local_schema_version INTEGER NOT NULL, protocol_version TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipt_print_jobs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sale_id TEXT NOT NULL, printer_id TEXT,
  receipt_payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','printing','printed','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL, printed_at TEXT,
  FOREIGN KEY(tenant_id,sale_id) REFERENCES offline_sales(tenant_id,id)
);
