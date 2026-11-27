-- migrate: expand-contract-exempt 042 runs in one transaction because the NOT VALID/VALIDATE sequence must be atomic with the parent UNIQUE (tenant_id, id) indexes; the one-time SHARE locks are acceptable and documented in the header.
-- 042_tenant_composite_fks.sql
-- DB-011 (Phase 1 item 1.26): cross-tenant composite foreign keys.
--
-- Problem: every tenant-scoped table carries its own tenant_id plus
-- independent FKs to the referenced entity and to tenants. Nothing forces
-- the two to agree, so a bug, backfill or import can create a row whose
-- tenant_id is tenant A while its ref_id points at tenant B row. FK checks
-- run with the owner privileges, so RLS does not block the write.
--
-- Fix: UNIQUE (tenant_id, id) on each parent and a composite
-- FOREIGN KEY (tenant_id, <ref>_id) REFERENCES <parent> (tenant_id, id) on
-- each tenant-scoped child. Additive only.
--
-- Live-data strategy: pre-flight detection BEFORE any lock, then parent
-- UNIQUE indexes, then ADD CONSTRAINT ... NOT VALID, then VALIDATE (scans
-- existing rows while concurrent writes continue).

-- 1. Pre-flight: detect cross-tenant rows BEFORE taking any lock.
--    If this raises, repair with e.g. (per reported pair):
--      UPDATE <child> c SET tenant_id = p.tenant_id
--        FROM <parent> p WHERE p.id = c.<ref>_id AND p.tenant_id <> c.tenant_id;
--    or delete the orphan rows, then re-run migrate:super.
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_report text := '';
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad FROM products p JOIN categories c ON c.id = p.category_id WHERE c.tenant_id <> p.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  products.category_id -> categories: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM variants v JOIN products p ON p.id = v.product_id WHERE p.tenant_id <> v.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  variants.product_id -> products: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM barcodes b JOIN variants v ON v.id = b.variant_id WHERE v.tenant_id <> b.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  barcodes.variant_id -> variants: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM stock_movements s JOIN variants v ON v.id = s.variant_id WHERE v.tenant_id <> s.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  stock_movements.variant_id -> variants: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.tenant_id <> o.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  orders.customer_id -> customers: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.tenant_id <> i.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  order_items.order_id -> orders: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM order_items i JOIN variants v ON v.id = i.variant_id WHERE v.tenant_id <> i.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  order_items.variant_id -> variants: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM invoices i JOIN orders o ON o.id = i.order_id WHERE o.tenant_id <> i.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  invoices.order_id -> orders: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.tenant_id <> p.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  payments.invoice_id -> invoices: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.tenant_id <> p.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  payments.order_id -> orders: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM shipments s JOIN orders o ON o.id = s.order_id WHERE o.tenant_id <> s.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  shipments.order_id -> orders: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM order_item_returns r JOIN order_items i ON i.id = r.order_item_id WHERE i.tenant_id <> r.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  order_item_returns.order_item_id -> order_items: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM return_requests r JOIN orders o ON o.id = r.order_id WHERE o.tenant_id <> r.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  return_requests.order_id -> orders: ' || v_bad || ' row(s)'; END IF;

  SELECT count(*) INTO v_bad FROM return_requests r JOIN order_items i ON i.id = r.order_item_id WHERE i.tenant_id <> r.tenant_id;
  IF v_bad > 0 THEN v_report := v_report || E'\n  return_requests.order_item_id -> order_items: ' || v_bad || ' row(s)'; END IF;

  IF v_report <> '' THEN
    RAISE EXCEPTION '042: cross-tenant references exist; repair before migrating:%', v_report;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- 2. Parent unique constraints: UNIQUE (tenant_id, id).
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX categories_tenant_id_id_uniq ON categories (tenant_id, id);
ALTER TABLE categories ADD CONSTRAINT categories_tenant_id_id_key UNIQUE USING INDEX categories_tenant_id_id_uniq;

CREATE UNIQUE INDEX products_tenant_id_id_uniq ON products (tenant_id, id);
ALTER TABLE products ADD CONSTRAINT products_tenant_id_id_key UNIQUE USING INDEX products_tenant_id_id_uniq;

CREATE UNIQUE INDEX customers_tenant_id_id_uniq ON customers (tenant_id, id);
ALTER TABLE customers ADD CONSTRAINT customers_tenant_id_id_key UNIQUE USING INDEX customers_tenant_id_id_uniq;

CREATE UNIQUE INDEX variants_tenant_id_id_uniq ON variants (tenant_id, id);
ALTER TABLE variants ADD CONSTRAINT variants_tenant_id_id_key UNIQUE USING INDEX variants_tenant_id_id_uniq;

CREATE UNIQUE INDEX orders_tenant_id_id_uniq ON orders (tenant_id, id);
ALTER TABLE orders ADD CONSTRAINT orders_tenant_id_id_key UNIQUE USING INDEX orders_tenant_id_id_uniq;

CREATE UNIQUE INDEX order_items_tenant_id_id_uniq ON order_items (tenant_id, id);
ALTER TABLE order_items ADD CONSTRAINT order_items_tenant_id_id_key UNIQUE USING INDEX order_items_tenant_id_id_uniq;

CREATE UNIQUE INDEX invoices_tenant_id_id_uniq ON invoices (tenant_id, id);
ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_id_id_key UNIQUE USING INDEX invoices_tenant_id_id_uniq;

-- ---------------------------------------------------------------------
-- 3. Composite FKs (NOT VALID: no existing-row scan on ADD).
-- ---------------------------------------------------------------------
ALTER TABLE products
  ADD CONSTRAINT products_tenant_category_fkey
  FOREIGN KEY (tenant_id, category_id) REFERENCES categories (tenant_id, id)
  NOT VALID;

ALTER TABLE variants
  ADD CONSTRAINT variants_tenant_product_fkey
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE barcodes
  ADD CONSTRAINT barcodes_tenant_variant_fkey
  FOREIGN KEY (tenant_id, variant_id) REFERENCES variants (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_tenant_variant_fkey
  FOREIGN KEY (tenant_id, variant_id) REFERENCES variants (tenant_id, id) ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE orders
  ADD CONSTRAINT orders_tenant_customer_fkey
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
  NOT VALID;

ALTER TABLE order_items
  ADD CONSTRAINT order_items_tenant_order_fkey
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE order_items
  ADD CONSTRAINT order_items_tenant_variant_fkey
  FOREIGN KEY (tenant_id, variant_id) REFERENCES variants (tenant_id, id) ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE invoices
  ADD CONSTRAINT invoices_tenant_order_fkey
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
  NOT VALID;

ALTER TABLE payments
  ADD CONSTRAINT payments_tenant_invoice_fkey
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
  NOT VALID;

ALTER TABLE payments
  ADD CONSTRAINT payments_tenant_order_fkey
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
  NOT VALID;

ALTER TABLE shipments
  ADD CONSTRAINT shipments_tenant_order_fkey
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE order_item_returns
  ADD CONSTRAINT order_item_returns_tenant_order_item_fkey
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE return_requests
  ADD CONSTRAINT return_requests_tenant_order_fkey
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

ALTER TABLE return_requests
  ADD CONSTRAINT return_requests_tenant_order_item_fkey
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items (tenant_id, id) ON DELETE CASCADE
  NOT VALID;

-- ---------------------------------------------------------------------
-- 4. VALIDATE existing rows (scans while concurrent writes continue).
-- ---------------------------------------------------------------------
ALTER TABLE products VALIDATE CONSTRAINT products_tenant_category_fkey;
ALTER TABLE variants VALIDATE CONSTRAINT variants_tenant_product_fkey;
ALTER TABLE barcodes VALIDATE CONSTRAINT barcodes_tenant_variant_fkey;
ALTER TABLE stock_movements VALIDATE CONSTRAINT stock_movements_tenant_variant_fkey;
ALTER TABLE orders VALIDATE CONSTRAINT orders_tenant_customer_fkey;
ALTER TABLE order_items VALIDATE CONSTRAINT order_items_tenant_order_fkey;
ALTER TABLE order_items VALIDATE CONSTRAINT order_items_tenant_variant_fkey;
ALTER TABLE invoices VALIDATE CONSTRAINT invoices_tenant_order_fkey;
ALTER TABLE payments VALIDATE CONSTRAINT payments_tenant_invoice_fkey;
ALTER TABLE payments VALIDATE CONSTRAINT payments_tenant_order_fkey;
ALTER TABLE shipments VALIDATE CONSTRAINT shipments_tenant_order_fkey;
ALTER TABLE order_item_returns VALIDATE CONSTRAINT order_item_returns_tenant_order_item_fkey;
ALTER TABLE return_requests VALIDATE CONSTRAINT return_requests_tenant_order_fkey;
ALTER TABLE return_requests VALIDATE CONSTRAINT return_requests_tenant_order_item_fkey;

