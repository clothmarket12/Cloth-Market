-- CI assertion for the starter runtime-role grant template.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clothhub_app' AND NOT rolsuper AND NOT rolbypassrls) THEN
        RAISE EXCEPTION 'clothhub_app role missing or privileged';
    END IF;
    IF has_schema_privilege('clothhub_app', 'public', 'CREATE') THEN
        RAISE EXCEPTION 'clothhub_app unexpectedly has CREATE on public schema';
    END IF;
    IF NOT has_table_privilege('clothhub_app', 'users', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'users', 'UPDATE')
       OR NOT has_table_privilege('clothhub_app', 'tenants', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'tenant_memberships', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'platform_memberships', 'SELECT')
       OR NOT has_table_privilege('clothhub_app', 'tenant_creation_idempotency', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'tenant_onboarding_submissions', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'tenant_onboarding_reviews', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'tenant_onboarding_idempotency', 'INSERT') THEN
        RAISE EXCEPTION 'clothhub_app missing M2 identity/tenant onboarding privileges';
    END IF;
    IF NOT has_table_privilege('clothhub_app', 'products', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'products', 'SELECT') THEN
        RAISE EXCEPTION 'clothhub_app missing required product table privileges';
    END IF;
    IF NOT has_table_privilege('clothhub_app', 'sessions', 'INSERT')
       OR NOT has_table_privilege('clothhub_app', 'cache', 'UPDATE')
       OR NOT has_table_privilege('clothhub_app', 'jobs', 'INSERT') THEN
        RAISE EXCEPTION 'clothhub_app missing framework runtime privileges';
    END IF;
    IF has_table_privilege('clothhub_app', 'migrations', 'INSERT') THEN
        RAISE EXCEPTION 'clothhub_app must not write the migrations table';
    END IF;
    IF NOT has_sequence_privilege('clothhub_app', 'personal_access_tokens_id_seq', 'USAGE')
       OR NOT has_sequence_privilege('clothhub_app', 'jobs_id_seq', 'USAGE')
       OR NOT has_sequence_privilege('clothhub_app', 'failed_jobs_id_seq', 'USAGE') THEN
        RAISE EXCEPTION 'clothhub_app missing required sequence privileges';
    END IF;
END $$;
