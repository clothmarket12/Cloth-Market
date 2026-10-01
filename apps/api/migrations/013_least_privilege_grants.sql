-- 013_least_privilege_grants.sql
-- Replaces the blanket GRANT ALL from 004_grants.sql with least privilege.
-- MUST be run as the postgres superuser (the app role cannot revoke grants
-- made by the superuser). Run AFTER 012_checkout_idempotency.sql.
--
--   psql -U postgres -d clothmarket -f 013_least_privilege_grants.sql

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM clothmarket;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM clothmarket;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM clothmarket;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM clothmarket;

GRANT USAGE ON SCHEMA public TO clothmarket;

-- Platform-level tables (no RLS): read-only for the application role.
-- Cross-tenant writes to these must go through dedicated admin paths.
GRANT SELECT ON tenants, users, plans, role_assignments, outbox_events TO clothmarket;

-- Billing and sequences are the only platform tables the app mutates.
GRANT SELECT, INSERT, UPDATE ON subscriptions, tenant_sequences TO clothmarket;

-- Append-only audit sink (BR-03, NFR-019): INSERT + SELECT only.
GRANT INSERT, SELECT ON audit_log TO clothmarket;

-- Tenant-scoped tables (RLS enforced): full DML is safe.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  categories, customers, products, variants, barcodes, stock_movements,
  orders, order_items, invoices, payments, shipments, shipping_zones,
  notifications, loyalty_ledger, api_keys, webhook_endpoints,
  checkout_idempotency, order_item_returns
  TO clothmarket;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO clothmarket;
