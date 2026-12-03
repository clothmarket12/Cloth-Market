-- ClothHub semantic composite-integrity constraints overlay v1.
-- Apply AFTER clothhub_supabase_reference_schema_v3_5.sql on a disposable PostgreSQL DB.
-- This is a one-time overlay for a fresh schema. Do not re-run against an already overlaid DB.
-- These constraints close same-tenant but wrong-branch/entity/product relationship gaps.

ALTER TABLE branches ADD CONSTRAINT uq_branches_tenant_entity_id UNIQUE (tenant_id, legal_entity_id, id);
ALTER TABLE registers ADD CONSTRAINT uq_registers_tenant_branch_id UNIQUE (tenant_id, branch_id, id);
ALTER TABLE stock_locations ADD CONSTRAINT uq_stock_locations_tenant_branch_id UNIQUE (tenant_id, branch_id, id);
ALTER TABLE devices ADD CONSTRAINT uq_devices_tenant_branch_id UNIQUE (tenant_id, branch_id, id);
ALTER TABLE devices ADD CONSTRAINT fk_devices_register_same_branch
  FOREIGN KEY (tenant_id, branch_id, register_id) REFERENCES registers (tenant_id, branch_id, id) ON DELETE RESTRICT;

ALTER TABLE product_variants ADD CONSTRAINT uq_variants_tenant_product_id UNIQUE (tenant_id, product_id, id);
ALTER TABLE product_media ADD CONSTRAINT fk_product_media_variant_belongs_to_product
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variants (tenant_id, product_id, id) ON DELETE RESTRICT;
ALTER TABLE product_reviews ADD CONSTRAINT fk_product_reviews_variant_belongs_to_product
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variants (tenant_id, product_id, id) ON DELETE RESTRICT;

ALTER TABLE stock_balances ADD CONSTRAINT fk_stock_balances_location_same_branch
  FOREIGN KEY (tenant_id, branch_id, stock_location_id) REFERENCES stock_locations (tenant_id, branch_id, id) ON DELETE RESTRICT;
ALTER TABLE stock_movements ADD CONSTRAINT fk_stock_movements_location_same_branch
  FOREIGN KEY (tenant_id, branch_id, stock_location_id) REFERENCES stock_locations (tenant_id, branch_id, id) ON DELETE RESTRICT;
ALTER TABLE stock_movements ADD CONSTRAINT fk_stock_movements_branch_same_entity
  FOREIGN KEY (tenant_id, legal_entity_id, branch_id) REFERENCES branches (tenant_id, legal_entity_id, id) ON DELETE RESTRICT;
ALTER TABLE offline_quota_leases ADD CONSTRAINT fk_offline_leases_device_same_branch
  FOREIGN KEY (tenant_id, branch_id, device_id) REFERENCES devices (tenant_id, branch_id, id) ON DELETE RESTRICT;

ALTER TABLE offline_quota_lease_lines ADD COLUMN branch_id uuid;
UPDATE offline_quota_lease_lines q
SET branch_id = l.branch_id
FROM offline_quota_leases l
WHERE l.tenant_id = q.tenant_id AND l.id = q.lease_id;
ALTER TABLE offline_quota_lease_lines ALTER COLUMN branch_id SET NOT NULL;
ALTER TABLE offline_quota_leases ADD CONSTRAINT uq_offline_leases_tenant_branch_id UNIQUE (tenant_id, branch_id, id);
ALTER TABLE offline_quota_lease_lines ADD CONSTRAINT fk_quota_line_lease_same_branch
  FOREIGN KEY (tenant_id, branch_id, lease_id) REFERENCES offline_quota_leases (tenant_id, branch_id, id) ON DELETE RESTRICT;
ALTER TABLE offline_quota_lease_lines ADD CONSTRAINT fk_quota_line_location_same_branch
  FOREIGN KEY (tenant_id, branch_id, stock_location_id) REFERENCES stock_locations (tenant_id, branch_id, id) ON DELETE RESTRICT;

ALTER TABLE sales ADD CONSTRAINT fk_sales_branch_matches_legal_entity
  FOREIGN KEY (tenant_id, legal_entity_id, branch_id) REFERENCES branches (tenant_id, legal_entity_id, id) ON DELETE RESTRICT;
ALTER TABLE sales ADD CONSTRAINT fk_sales_register_same_branch
  FOREIGN KEY (tenant_id, branch_id, register_id) REFERENCES registers (tenant_id, branch_id, id) ON DELETE RESTRICT;
ALTER TABLE sales ADD CONSTRAINT fk_sales_device_same_branch
  FOREIGN KEY (tenant_id, branch_id, device_id) REFERENCES devices (tenant_id, branch_id, id) ON DELETE RESTRICT;

-- A journal line's functional currency must be the legal entity's configured book currency.
ALTER TABLE legal_entities ADD CONSTRAINT uq_legal_entities_tenant_id_functional_currency
  UNIQUE (tenant_id, id, functional_currency);

ALTER TABLE chart_accounts ADD CONSTRAINT uq_accounts_tenant_entity_id UNIQUE (tenant_id, legal_entity_id, id);
ALTER TABLE fiscal_periods ADD CONSTRAINT uq_periods_tenant_entity_id UNIQUE (tenant_id, legal_entity_id, id);
ALTER TABLE journals ADD CONSTRAINT uq_journals_tenant_id_entity UNIQUE (tenant_id, id, legal_entity_id);
ALTER TABLE journals ADD CONSTRAINT fk_journal_period_same_entity
  FOREIGN KEY (tenant_id, legal_entity_id, fiscal_period_id) REFERENCES fiscal_periods (tenant_id, legal_entity_id, id) ON DELETE RESTRICT;
ALTER TABLE journal_lines ADD COLUMN legal_entity_id uuid;
UPDATE journal_lines jl
SET legal_entity_id = j.legal_entity_id
FROM journals j
WHERE j.tenant_id = jl.tenant_id AND j.id = jl.journal_id;
ALTER TABLE journal_lines ALTER COLUMN legal_entity_id SET NOT NULL;
ALTER TABLE journal_lines ADD CONSTRAINT fk_journal_line_parent_same_entity
  FOREIGN KEY (tenant_id, journal_id, legal_entity_id) REFERENCES journals (tenant_id, id, legal_entity_id) ON DELETE RESTRICT;
ALTER TABLE journal_lines ADD CONSTRAINT fk_journal_line_functional_currency_same_entity
  FOREIGN KEY (tenant_id, legal_entity_id, functional_currency_code)
  REFERENCES legal_entities (tenant_id, id, functional_currency) ON DELETE RESTRICT;
ALTER TABLE journal_lines ADD CONSTRAINT fk_journal_line_account_same_entity
  FOREIGN KEY (tenant_id, legal_entity_id, account_id) REFERENCES chart_accounts (tenant_id, legal_entity_id, id) ON DELETE RESTRICT;
ALTER TABLE journal_lines ADD CONSTRAINT fk_journal_line_branch_same_entity
  FOREIGN KEY (tenant_id, legal_entity_id, branch_id) REFERENCES branches (tenant_id, legal_entity_id, id) ON DELETE RESTRICT;
