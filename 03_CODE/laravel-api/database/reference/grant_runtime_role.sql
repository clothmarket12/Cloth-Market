-- Starter least-privilege privileges for the ClothHub Laravel API runtime.
-- Run after the starter Laravel migrations, as a database owner/admin.
-- This creates a NOLOGIN role only. Use secret management to grant LOGIN and set a password.
-- Do NOT grant table ownership, schema CREATE, BYPASSRLS, or migration privileges.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clothhub_app') THEN
        EXECUTE 'CREATE ROLE clothhub_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS';
    END IF;
END $$;

ALTER ROLE clothhub_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
REVOKE CREATE ON SCHEMA public FROM clothhub_app;
GRANT USAGE ON SCHEMA public TO clothhub_app;
DO $$
BEGIN
    IF has_schema_privilege('clothhub_app', 'public', 'CREATE') THEN
        RAISE EXCEPTION 'clothhub_app inherits CREATE on public schema; remove the inherited grant before continuing';
    END IF;
END $$;

-- Authentication identity: lookup only; onboarding/user lifecycle writes use separately reviewed paths.
GRANT SELECT, INSERT, UPDATE ON users TO clothhub_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON password_reset_tokens, personal_access_tokens TO clothhub_app;

-- Tenant discovery is self-read. M2 permits a user to create only their own owner membership; platform roles are provisioned out-of-band.
GRANT SELECT, INSERT, UPDATE ON tenants TO clothhub_app;
GRANT SELECT, INSERT ON tenant_memberships TO clothhub_app;
GRANT SELECT ON platform_memberships TO clothhub_app;
GRANT SELECT, INSERT ON tenant_creation_idempotency, tenant_onboarding_idempotency TO clothhub_app;

-- Tenant-owned operational tables. RLS remains the row-level boundary for every statement.
GRANT SELECT, INSERT, UPDATE, DELETE ON
    branches, devices, products, product_variants, product_media, product_reviews, membership_branch_access, legal_entities,
    product_categories, product_brands, product_collections, product_attribute_definitions, product_variant_attribute_values,
    product_localizations, product_size_charts, product_size_chart_rows, price_books, price_book_entries, product_barcodes,
    barcode_print_templates, product_channel_listings, stock_locations, inventory_balances, offline_stock_quota_leases,
    offline_stock_quota_lease_lines, sync_commands, outbox_messages, idempotency_keys
TO clothhub_app;

GRANT SELECT, INSERT, UPDATE ON tenant_onboarding_submissions TO clothhub_app;
GRANT SELECT, INSERT ON tenant_onboarding_reviews TO clothhub_app;

-- Starter database-backed session, cache and queue drivers.
GRANT SELECT, INSERT, UPDATE, DELETE ON
    sessions, cache, cache_locks, jobs, job_batches, failed_jobs
TO clothhub_app;

-- Big-increment IDs used by Sanctum tokens and the database queue / failed-job adapters.
GRANT USAGE, SELECT ON SEQUENCE
    personal_access_tokens_id_seq, jobs_id_seq, failed_jobs_id_seq
TO clothhub_app;

-- Migrations table is intentionally not granted to the runtime role.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = 'clothhub_app' AND (rolsuper OR rolbypassrls)
    ) THEN
        RAISE EXCEPTION 'clothhub_app must not be superuser or BYPASSRLS';
    END IF;
END $$;
