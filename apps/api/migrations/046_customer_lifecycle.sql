-- 046_customer_lifecycle.sql
-- cus-01 (Phase 2 item 2.15): customer create/update/archive endpoints +
-- email/city capture + detail enrichment (FR-CRM-001/002/003).
-- The customers table already had email (never written) but no city and no
-- archive marker. Adds:
--   city        text          free-text city (FR-CRM-001). Addresses stay
--                             free-form ('House, street, city'), so no
--                             backfill is attempted; city is captured from
--                             the storefront account form going forward.
--   archived_at timestamptz   soft-archive marker set by DELETE /customers
--                             (order references preserved). The default
--                             list excludes archived rows; any new customer
--                             activity (checkout/POS attach/address book/
--                             profile) clears it again.
-- Both columns are nullable and additive: no CHECK constraints and no index
-- builds, so this file is transactional and complies with the
-- expand/contract discipline (DB-012) without an exemption header.

ALTER TABLE customers ADD COLUMN city text;
ALTER TABLE customers ADD COLUMN archived_at timestamptz;
