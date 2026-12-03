DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clothhub_test_app') THEN
    CREATE ROLE clothhub_test_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO clothhub_test_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  tenants, tenant_memberships, branches, devices, products, product_variants, product_media,
  product_reviews, membership_branch_access, stock_locations, inventory_balances, offline_stock_quota_leases,
  offline_stock_quota_lease_lines, sync_commands, outbox_messages, idempotency_keys, legal_entities
TO clothhub_test_app;

-- Global identity/token tables are outside tenant RLS in this one-country scaffold.
GRANT SELECT, INSERT, UPDATE, DELETE ON users, password_reset_tokens, personal_access_tokens TO clothhub_test_app;
GRANT SELECT ON platform_memberships TO clothhub_test_app;
GRANT SELECT, INSERT ON tenant_creation_idempotency, tenant_onboarding_idempotency TO clothhub_test_app;
GRANT SELECT, INSERT, UPDATE ON tenant_onboarding_submissions TO clothhub_test_app;
GRANT SELECT, INSERT ON tenant_onboarding_reviews TO clothhub_test_app;
GRANT USAGE, SELECT ON SEQUENCE personal_access_tokens_id_seq TO clothhub_test_app;

-- The end-to-end API test runs the protected Laravel request as this role.
-- It therefore needs the same limited session/cache/queue table privileges as clothhub_app.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  sessions, cache, cache_locks, jobs, job_batches, failed_jobs
TO clothhub_test_app;
GRANT USAGE, SELECT ON SEQUENCE jobs_id_seq, failed_jobs_id_seq TO clothhub_test_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON membership_branch_access TO clothhub_test_app;
