-- 001_initial_schema.sql
-- ClothMarket initial schema (PostgreSQL 16).
-- Money is integer paisa (bigint). Tenant isolation: tenant_id + row-level security.
-- Decisions documented in docs/Database-Schema.md.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ===== Enums =====
CREATE TYPE shop_status AS ENUM ('pending', 'approved', 'suspended', 'deleted');
CREATE TYPE subscription_status AS ENUM ('trial', 'active', 'dunning', 'suspended', 'cancelled');
CREATE TYPE user_status AS ENUM ('active', 'blocked');
CREATE TYPE role_name AS ENUM ('owner', 'staff', 'admin', 'customer');
CREATE TYPE product_status AS ENUM ('draft', 'active', 'archived');
CREATE TYPE barcode_type AS ENUM ('EAN13', 'UPCA', 'Code128');
CREATE TYPE stock_reason AS ENUM ('received', 'damaged', 'count_adjustment', 'sale', 'return');
CREATE TYPE order_source AS ENUM ('pos', 'storefront', 'marketplace');
CREATE TYPE order_status AS ENUM ('pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned');
CREATE TYPE order_item_status AS ENUM ('reserved', 'deducted', 'restored', 'refunded');
CREATE TYPE payment_status AS ENUM ('pending', 'paid', 'failed', 'refunded', 'partially_refunded');
CREATE TYPE payment_method AS ENUM ('cash', 'card', 'jazzcash', 'easypaisa', 'split');
CREATE TYPE invoice_type AS ENUM ('sale', 'credit', 'subscription');
CREATE TYPE shipment_status AS ENUM ('booked', 'in_transit', 'delivered', 'undelivered', 'picked_up');
CREATE TYPE notification_channel AS ENUM ('email', 'sms', 'whatsapp', 'push', 'in_app');
CREATE TYPE notification_status AS ENUM ('queued', 'sent', 'failed');
CREATE TYPE outbox_status AS ENUM ('pending', 'published', 'failed');

-- ===== Platform-level tables (no tenant scoping) =====

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone varchar(20) NOT NULL UNIQUE,
  email text,
  name text NOT NULL,
  password_hash text,                -- null for OTP-only accounts
  status user_status NOT NULL DEFAULT 'active',
  locale varchar(5) NOT NULL DEFAULT 'en',
  totp_secret text,                  -- admin 2FA (FR-AUTH-007)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uniq ON users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  monthly_price_paisa bigint NOT NULL CHECK (monthly_price_paisa >= 0),
  yearly_price_paisa bigint NOT NULL CHECK (yearly_price_paisa >= 0),
  limits jsonb NOT NULL DEFAULT '{}',
  commission_bps integer NOT NULL DEFAULT 0,
  commission_cap_paisa bigint,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(30) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,30}$'),
  name text NOT NULL,
  status shop_status NOT NULL DEFAULT 'pending',
  plan_id uuid REFERENCES plans(id),
  settings jsonb NOT NULL DEFAULT '{}',
  tax_classes jsonb NOT NULL DEFAULT '[]',
  invoice_prefix varchar(10) NOT NULL DEFAULT 'INV',
  deleted_at timestamptz,            -- grace period per BR-13
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  plan_id uuid NOT NULL REFERENCES plans(id),
  cycle text NOT NULL CHECK (cycle IN ('monthly', 'yearly')),
  status subscription_status NOT NULL DEFAULT 'trial',
  current_period_end timestamptz NOT NULL,
  payment_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX subscriptions_one_active_idx
  ON subscriptions (tenant_id)
  WHERE status IN ('trial', 'active', 'dunning');

CREATE TABLE role_assignments (
  user_id uuid NOT NULL REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  role role_name NOT NULL,
  permissions jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tenant_id)
);

-- ===== Tenant-scoped tables (RLS enabled below) =====

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  parent_id uuid REFERENCES categories(id),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid REFERENCES users(id), -- null for guest checkout
  name text NOT NULL,
  phone varchar(20) NOT NULL,
  email text,
  addresses jsonb NOT NULL DEFAULT '[]',
  notes text,
  total_orders integer NOT NULL DEFAULT 0,
  total_spent_paisa bigint NOT NULL DEFAULT 0,
  last_order_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, phone)
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  brand text,
  category_id uuid REFERENCES categories(id),
  tax_class text NOT NULL DEFAULT 'std',
  status product_status NOT NULL DEFAULT 'draft',
  images jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  sku text NOT NULL,
  size text,
  color text,
  price_paisa bigint NOT NULL CHECK (price_paisa >= 0),
  compare_at_paisa bigint CHECK (compare_at_paisa >= 0),
  stock integer NOT NULL DEFAULT 0,
  low_stock_threshold integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- BR-06: SKU unique per shop, case-insensitive (expression requires an index).
CREATE UNIQUE INDEX variants_sku_uniq ON variants (tenant_id, upper(sku));

CREATE TABLE barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  code varchar(64) NOT NULL,
  type barcode_type NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- BR-07: internal labels unique per shop; external codes unique per shop while active.
CREATE UNIQUE INDEX barcodes_internal_uniq ON barcodes (tenant_id, code) WHERE type = 'Code128';
CREATE UNIQUE INDEX barcodes_external_uniq ON barcodes (tenant_id, code) WHERE type <> 'Code128' AND is_active;

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  delta integer NOT NULL,
  reason stock_reason NOT NULL,
  ref_type text,                     -- order | invoice | adjustment
  ref_id uuid,
  note text,
  staff_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  number text NOT NULL,
  source order_source NOT NULL,
  status order_status NOT NULL DEFAULT 'pending',
  customer_id uuid REFERENCES customers(id),
  customer_snapshot jsonb NOT NULL DEFAULT '{}',
  subtotal_paisa bigint NOT NULL DEFAULT 0,
  discount_paisa bigint NOT NULL DEFAULT 0,
  tax_paisa bigint NOT NULL DEFAULT 0,
  shipping_paisa bigint NOT NULL DEFAULT 0,
  total_paisa bigint NOT NULL DEFAULT 0,
  paid_paisa bigint NOT NULL DEFAULT 0,
  cod_flag boolean NOT NULL DEFAULT false,
  timeline jsonb NOT NULL DEFAULT '[]',
  tracking_no text,
  commission_paisa bigint,           -- set on delivery per BR-16
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name_snapshot text NOT NULL,
  sku_snapshot text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  unit_price_paisa bigint NOT NULL CHECK (unit_price_paisa >= 0),
  discount_paisa bigint NOT NULL DEFAULT 0,
  tax_paisa bigint NOT NULL DEFAULT 0,
  status order_item_status NOT NULL DEFAULT 'reserved',  -- BR-05 state machine
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  order_id uuid REFERENCES orders(id),
  type invoice_type NOT NULL,
  number text NOT NULL,
  sequence bigint NOT NULL,          -- from next_tenant_seq(), BR-09
  total_paisa bigint NOT NULL DEFAULT 0,
  tax_breakdown jsonb NOT NULL DEFAULT '[]',
  pdf_url text,
  voided boolean NOT NULL DEFAULT false,
  void_reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid REFERENCES invoices(id),
  order_id uuid REFERENCES orders(id),
  method payment_method NOT NULL,
  gateway_ref text,
  amount_paisa bigint NOT NULL CHECK (amount_paisa > 0),
  status payment_status NOT NULL DEFAULT 'pending',
  captured_at timestamptz,
  refunds jsonb NOT NULL DEFAULT '[]',
  idempotency_key uuid NOT NULL UNIQUE,   -- NFR-013
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  courier text NOT NULL,
  tracking_no text,
  label_url text,
  status shipment_status NOT NULL DEFAULT 'booked',
  cod_amount_paisa bigint NOT NULL DEFAULT 0,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id),  -- null = platform-wide
  recipient_user_id uuid REFERENCES users(id),
  channel notification_channel NOT NULL,
  template text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status notification_status NOT NULL DEFAULT 'queued',
  error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ===== Cross-cutting tables =====

-- Append-only: the application role has INSERT-only grants on this table;
-- updates/deletes are impossible through the API (BR-03, NFR-019).
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor uuid,                        -- FK omitted so history survives user deletion
  tenant_id uuid,
  action text NOT NULL,
  resource text NOT NULL,
  before jsonb,
  after jsonb,
  reason text,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Transactional outbox: rows are written in the same transaction as the
-- business change; workers publish them to BullMQ (Architecture.md section 4).
CREATE TABLE outbox_events (
  id bigserial PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status outbox_status NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_sequences (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,                -- 'invoice' | 'order' | 'credit_note'
  next_value bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, kind)
);

-- Per-tenant gapless-safe sequence for order/invoice numbering (BR-09).
-- First call returns 1; subsequent calls increment atomically under the row lock.
CREATE OR REPLACE FUNCTION next_tenant_seq(p_tenant uuid, p_kind text)
RETURNS bigint
LANGUAGE sql
AS $$
  INSERT INTO tenant_sequences (tenant_id, kind, next_value)
  VALUES (p_tenant, p_kind, 1)
  ON CONFLICT (tenant_id, kind)
  DO UPDATE SET next_value = tenant_sequences.next_value + 1
  RETURNING next_value;
$$;

-- ===== Indexes =====
CREATE INDEX categories_tenant_idx ON categories (tenant_id);
CREATE INDEX customers_tenant_phone_idx ON customers (tenant_id, phone);
CREATE INDEX products_tenant_status_idx ON products (tenant_id, status);
CREATE INDEX products_name_trgm_idx ON products USING gin (name gin_trgm_ops);
CREATE INDEX variants_product_idx ON variants (product_id);
CREATE INDEX barcodes_code_idx ON barcodes (tenant_id, code);
CREATE INDEX stock_movements_variant_idx ON stock_movements (variant_id, created_at DESC);
CREATE INDEX orders_tenant_created_idx ON orders (tenant_id, created_at DESC);
CREATE INDEX orders_customer_idx ON orders (tenant_id, customer_id);
CREATE INDEX order_items_order_idx ON order_items (order_id);
CREATE INDEX invoices_tenant_created_idx ON invoices (tenant_id, created_at DESC);
CREATE INDEX payments_order_idx ON payments (tenant_id, order_id);
CREATE INDEX shipments_order_idx ON shipments (order_id);
CREATE INDEX notifications_tenant_idx ON notifications (tenant_id, created_at DESC);
CREATE INDEX audit_log_tenant_created_idx ON audit_log (tenant_id, created_at DESC);
CREATE INDEX outbox_pending_idx ON outbox_events (created_at) WHERE status = 'pending';

-- ===== Row-level security (tenant isolation layer 4 of 4) =====
-- The API sets the tenant context per request:
--   SELECT set_config('app.tenant_id', '<tenant-uuid>', true);
-- Shop tokens scope to their own tenant; admin support sessions scope to the
-- target tenant (audited per BR-03). When unset, comparisons yield NULL and
-- RLS denies all tenant rows (fail-closed).

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY categories_tenant_scope ON categories
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY customers_tenant_scope ON customers
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_tenant_scope ON products
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE variants ENABLE ROW LEVEL SECURITY;
CREATE POLICY variants_tenant_scope ON variants
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE barcodes ENABLE ROW LEVEL SECURITY;
CREATE POLICY barcodes_tenant_scope ON barcodes
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_tenant_scope ON stock_movements
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY orders_tenant_scope ON orders
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_items_tenant_scope ON order_items
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY invoices_tenant_scope ON invoices
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_tenant_scope ON payments
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE shipments ENABLE ROW LEVEL SECURITY;
CREATE POLICY shipments_tenant_scope ON shipments
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_tenant_scope ON notifications
  FOR ALL
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
