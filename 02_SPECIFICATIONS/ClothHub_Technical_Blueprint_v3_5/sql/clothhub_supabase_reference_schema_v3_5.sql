-- ClothHub PostgreSQL reference schema v3.5
-- Target: Supabase-managed PostgreSQL country data plane.
-- IMPORTANT: This is a reviewed starting baseline, not a complete production migration.
-- v3.10 adversarial delta: journal_lines now requires transaction and functional currency amounts plus FX rate snapshot; see overlays 004/006 and ACCOUNTING_POSTING_INVARIANTS_v1.md.
-- All business writes are performed by Laravel. Do not ship DB credentials/secret keys to clients.
-- Apply to a disposable project first; review roles, RLS, regions, constraints and migration order.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- COUNTRY PLANE: minimal organization and tenant boundary
CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code char(2) NOT NULL,
  tenant_slug text NOT NULL,
  display_name text NOT NULL,
  lifecycle_status text NOT NULL CHECK (lifecycle_status IN ('pending','active','suspended','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (country_code, tenant_slug),
  UNIQUE (id, country_code)
);

CREATE TABLE IF NOT EXISTS legal_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  country_code char(2) NOT NULL,
  legal_name text NOT NULL,
  registration_no text,
  functional_currency char(3) NOT NULL,
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, registration_no),
  FOREIGN KEY (tenant_id, country_code) REFERENCES tenants(id, country_code)
);

CREATE TABLE IF NOT EXISTS branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  branch_code text NOT NULL,
  name text NOT NULL,
  timezone text NOT NULL,
  address jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, branch_code),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT
);


CREATE TABLE IF NOT EXISTS brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid,
  name text NOT NULL,
  slug text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  register_code text NOT NULL,
  register_type text NOT NULL DEFAULT 'retail_pos',
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, branch_id, register_code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS stock_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  location_code text NOT NULL,
  location_type text NOT NULL CHECK (location_type IN ('sellable','backroom','display','quarantine','damaged','transit')),
  is_sellable boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, branch_id, location_code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT
);

-- IDENTITY / DEVICE (global identities are referenced by UUID; account authority is separate)
CREATE TABLE IF NOT EXISTS tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  global_identity_id uuid NOT NULL,
  membership_status text NOT NULL DEFAULT 'active',
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, global_identity_id)
);

CREATE TABLE IF NOT EXISTS devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  register_id uuid,
  device_public_key text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('flutter_android','flutter_ios','tauri_windows','tauri_macos','tauri_linux')),
  app_version text NOT NULL,
  device_status text NOT NULL DEFAULT 'active',
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, device_public_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, register_id) REFERENCES registers(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_devices_tenant_status ON devices(tenant_id, device_status);

-- CATALOGUE
CREATE TABLE IF NOT EXISTS categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  parent_id uuid,
  name text NOT NULL,
  slug text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, parent_id, slug),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES categories(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  brand_id uuid,
  category_id uuid,
  style_code text NOT NULL,
  name text NOT NULL,
  description text,
  product_status text NOT NULL DEFAULT 'draft' CHECK (product_status IN ('draft','active','discontinued','archived')),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private')),
  public_since timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, style_code),
  FOREIGN KEY (tenant_id, category_id) REFERENCES categories(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, brand_id) REFERENCES brands(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_products_public_feed ON products(tenant_id, product_status, visibility, updated_at DESC);

CREATE TABLE IF NOT EXISTS product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  sku text NOT NULL,
  size_code text,
  color_code text,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  variant_status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(tenant_id, product_id);

CREATE TABLE IF NOT EXISTS product_barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  variant_id uuid NOT NULL,
  barcode text NOT NULL,
  symbology text NOT NULL DEFAULT 'auto',
  is_primary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, barcode),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT
);

-- Category and brand masters are soft-deleted/archived; product references are restricted
-- so a tenant_id column is never nulled by a composite foreign-key delete action.

-- MEDIA METADATA ONLY; binary objects live in approved object storage
CREATE TABLE IF NOT EXISTS product_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  variant_id uuid,
  media_type text NOT NULL CHECK (media_type IN ('image','uploaded_video','youtube')),
  source_type text NOT NULL CHECK (source_type IN ('object_storage','youtube_embed')),
  object_key text,
  youtube_video_id text,
  duration_seconds integer,
  width integer,
  height integer,
  sort_order integer NOT NULL DEFAULT 0,
  is_primary boolean NOT NULL DEFAULT false,
  processing_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((source_type='object_storage' AND object_key IS NOT NULL AND youtube_video_id IS NULL)
      OR (source_type='youtube_embed' AND youtube_video_id IS NOT NULL AND object_key IS NULL)),
  CHECK (media_type <> 'uploaded_video' OR (duration_seconds IS NOT NULL AND duration_seconds BETWEEN 15 AND 60 AND width IS NOT NULL AND height IS NOT NULL AND GREATEST(width,height) <= 1280 AND LEAST(width,height) <= 720)),
  CHECK (media_type <> 'youtube' OR duration_seconds IS NULL OR duration_seconds BETWEEN 15 AND 60)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_product_primary_image ON product_media(tenant_id, product_id) WHERE is_primary AND media_type='image';
CREATE INDEX IF NOT EXISTS idx_product_media_order ON product_media(tenant_id, product_id, sort_order);

CREATE TABLE IF NOT EXISTS channel_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  channel_code text NOT NULL,
  publication_status text NOT NULL CHECK (publication_status IN ('unpublished','pending','published','blocked')),
  published_at timestamptz,
  unpublished_at timestamptz,
  UNIQUE (tenant_id, product_id, channel_code),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE RESTRICT
);

-- REVIEWS AND SENTIMENT
CREATE TABLE IF NOT EXISTS product_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL,
  variant_id uuid,
  customer_id uuid NOT NULL,
  order_line_id uuid,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment text,
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','published','rejected','hidden','removed')),
  verified_purchase boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_reviews_product_status ON product_reviews(tenant_id, product_id, review_status, created_at DESC);

CREATE TABLE IF NOT EXISTS review_sentiment_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  review_id uuid NOT NULL,
  language_code text,
  sentiment_label text NOT NULL CHECK (sentiment_label IN ('positive','neutral','negative','mixed','unknown')),
  confidence numeric(5,4) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  model_id text NOT NULL,
  model_version text NOT NULL,
  aspect_results jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, review_id, model_id, model_version),
  FOREIGN KEY (tenant_id, review_id) REFERENCES product_reviews(tenant_id, id) ON DELETE RESTRICT
);

-- INVENTORY / OFFLINE QUOTAS
CREATE TABLE IF NOT EXISTS stock_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  on_hand_qty numeric(18,4) NOT NULL DEFAULT 0,
  reserved_qty numeric(18,4) NOT NULL DEFAULT 0,
  allocated_qty numeric(18,4) NOT NULL DEFAULT 0,
  in_transit_qty numeric(18,4) NOT NULL DEFAULT 0,
  row_version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, stock_location_id, variant_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, stock_location_id) REFERENCES stock_locations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  movement_type text NOT NULL,
  quantity_delta numeric(18,4) NOT NULL,
  unit_cost numeric(20,4),
  currency_code char(3),
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, stock_location_id) REFERENCES stock_locations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_variant_date ON stock_movements(tenant_id, variant_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS offline_quota_leases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  lease_version bigint NOT NULL,
  signature text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, device_id, lease_version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > issued_at)
);

CREATE TABLE IF NOT EXISTS offline_quota_lease_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lease_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  allocated_qty numeric(18,4) NOT NULL CHECK (allocated_qty >= 0),
  consumed_qty numeric(18,4) NOT NULL DEFAULT 0 CHECK (consumed_qty >= 0),
  released_qty numeric(18,4) NOT NULL DEFAULT 0 CHECK (released_qty >= 0),
  UNIQUE (lease_id, variant_id, stock_location_id),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES offline_quota_leases(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, stock_location_id) REFERENCES stock_locations(tenant_id, id) ON DELETE RESTRICT,
  CHECK (consumed_qty + released_qty <= allocated_qty)
);

-- SALES
CREATE TABLE IF NOT EXISTS sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  register_id uuid,
  device_id uuid,
  customer_id uuid,
  sale_number text NOT NULL,
  sale_status text NOT NULL,
  currency_code char(3) NOT NULL,
  subtotal numeric(20,4) NOT NULL,
  discount_total numeric(20,4) NOT NULL DEFAULT 0,
  tax_total numeric(20,4) NOT NULL DEFAULT 0,
  total numeric(20,4) NOT NULL,
  occurred_at timestamptz NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, legal_entity_id, sale_number),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS sale_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  sale_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  sku_snapshot text NOT NULL,
  product_name_snapshot text NOT NULL,
  variant_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price numeric(20,4) NOT NULL,
  discount_amount numeric(20,4) NOT NULL DEFAULT 0,
  tax_amount numeric(20,4) NOT NULL DEFAULT 0,
  line_total numeric(20,4) NOT NULL,
  unit_cost_snapshot numeric(20,4),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS sale_tenders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  sale_id uuid NOT NULL,
  tender_type text NOT NULL,
  amount numeric(20,4) NOT NULL CHECK (amount >= 0),
  currency_code char(3) NOT NULL,
  provider_reference text,
  tender_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales(tenant_id, id) ON DELETE RESTRICT
);

-- OFFLINE COMMAND INBOX
CREATE TABLE IF NOT EXISTS offline_sync_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  batch_type text NOT NULL,
  first_sequence bigint NOT NULL,
  last_sequence bigint NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (device_id, batch_type, request_hash),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices(tenant_id, id) ON DELETE RESTRICT,
  CHECK (last_sequence >= first_sequence)
);

CREATE TABLE IF NOT EXISTS offline_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  command_id uuid NOT NULL,
  sequence_no bigint NOT NULL,
  command_type text NOT NULL,
  payload_version integer NOT NULL,
  payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  processing_status text NOT NULL DEFAULT 'received',
  accepted_at timestamptz,
  result jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, command_id),
  UNIQUE (device_id, sequence_no),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL,
  command_id uuid NOT NULL,
  conflict_code text NOT NULL,
  evidence jsonb NOT NULL,
  resolution_status text NOT NULL DEFAULT 'open',
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, device_id) REFERENCES devices(tenant_id, id) ON DELETE RESTRICT
);

-- ACCOUNTING
CREATE TABLE IF NOT EXISTS chart_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  account_code text NOT NULL,
  account_name text NOT NULL,
  account_type text NOT NULL,
  parent_id uuid,
  is_control_account boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  UNIQUE (tenant_id, id),
  UNIQUE (legal_entity_id, account_code),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES chart_accounts(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS fiscal_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  fiscal_year text NOT NULL,
  period_no integer NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL CHECK (status IN ('open','soft_closed','closed','locked')),
  closed_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (legal_entity_id, fiscal_year, period_no),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT,
  CHECK (ends_on >= starts_on)
);

CREATE TABLE IF NOT EXISTS journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  legal_entity_id uuid NOT NULL,
  fiscal_period_id uuid NOT NULL,
  journal_no text NOT NULL,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','posted','reversed')),
  idempotency_key text NOT NULL,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (legal_entity_id, journal_no),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, fiscal_period_id) REFERENCES fiscal_periods(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  journal_id uuid NOT NULL,
  account_id uuid NOT NULL,
  branch_id uuid,
  -- Transaction-currency amounts preserve the source-document amount on each line.
  debit numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency_code char(3) NOT NULL,
  -- Every journal line is also expressed in the legal entity's functional currency.
  -- Posting balances only these functional amounts; transaction amounts may be in
  -- different currencies within one journal.
  functional_currency_code char(3) NOT NULL,
  functional_debit numeric(20,4) NOT NULL CHECK (functional_debit >= 0),
  functional_credit numeric(20,4) NOT NULL CHECK (functional_credit >= 0),
  exchange_rate_to_functional numeric(24,12) NOT NULL CHECK (exchange_rate_to_functional > 0),
  exchange_rate_source text NOT NULL DEFAULT 'manual',
  exchange_rate_at timestamptz NOT NULL DEFAULT now(),
  description text,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journals(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, account_id) REFERENCES chart_accounts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  CHECK ((debit > 0 AND functional_debit > 0 AND functional_credit = 0)
      OR (credit > 0 AND functional_credit > 0 AND functional_debit = 0)),
  CHECK (functional_debit = round(debit * exchange_rate_to_functional, 4)
     AND functional_credit = round(credit * exchange_rate_to_functional, 4)),
  CHECK (currency_code <> functional_currency_code OR exchange_rate_to_functional = 1)
);

-- PRODUCT / MEDIA / REVIEW / STOCK ledgers are tenant-scoped by composite keys above.

-- RLS is applied after all tables and semantic constraints exist.
-- Use 005_full_schema_transaction_local_rls_v1.sql, not partial per-table policy examples.
