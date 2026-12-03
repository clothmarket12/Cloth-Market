# PostgreSQL RLS and role provisioning — development and deployment guide

The SQL in this folder is a reviewed starter reference. It must be applied to a disposable database first, then adapted and approved for the selected Supabase project. Keep DDL/migration credentials separate from Laravel runtime credentials.

## Required order

1. Configure `DB_MIGRATION_*` for a DDL-capable migration/owner identity. Keep `DB_*` configured for the restricted `clothhub_app` runtime identity.
2. Run the starter migrations using `php artisan migrate --database=pgsql_migrations`.
3. As a database owner/admin, apply `rls_app_role_policies.sql`, then `grant_runtime_role.sql`.
4. The grant script creates `clothhub_app` with `NOLOGIN` if it does not exist and grants the starter app's explicit table/sequence privileges. Use secret management to grant `LOGIN` and set a unique random password. Do not commit or paste the password into documentation or client code.
5. Confirm `clothhub_app` is `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, does not own tenant tables, is not a member of a privileged role, and cannot `CREATE` in `public`. Do not grant it DDL, `TRUNCATE`, migration-table or owner privileges.
6. For the full reference schema, use a separate disposable database: apply `clothhub_supabase_reference_schema_v3_5.sql`, then `004_semantic_composite_constraints_v1.sql`, then `005_full_schema_transaction_local_rls_v1.sql`. Do not mix the desktop-local schema with cloud schema objects in a single deployment.
7. Run the RLS test using a non-owner/non-superuser/non-BYPASSRLS role. The CI role `clothhub_test_app` is `NOLOGIN` and used only by `SET LOCAL ROLE` inside the test transaction; it is not the deployment runtime role.

## Role boundaries and current limitations

- `grant_runtime_role.sql` is a starter least-privilege grant template, not a production role/password provisioning system. It creates `clothhub_app` without LOGIN when absent and verifies that the app role does not inherit `CREATE` on the public schema. Correct broader PUBLIC/schema grants separately rather than granting ownership to the app role.
- `pgsql_migrations` is a separate DDL-capable connection used only for migrations. Never deploy the migration credential to web/API processes.
- The starter grant list covers only the current starter tables. Every new module needs reviewed table, sequence and RLS grants before application code may use it.
- The current tenant-membership policy supports self-read only. Tenant creation and member invite/role/revocation writes are intentionally not enabled by a permissive generic policy. Implement them through a reviewed provisioning service/function with explicit authorization and tests.
- Global `users`, password reset tokens, personal access tokens and Laravel framework tables are outside tenant RLS in this one-country scaffold. Their table/sequence access is still restricted by the grant template and application authorization.
- Tenant outbox processing requires a job-specific, verified tenant context and transaction. No global worker bypass is defined. System-wide events belong in a separate system-owned table and role.
- All tenant-protected SQL in an HTTP request must use the same Laravel database connection and the middleware-managed transaction. Do not stream tenant DB work after the response transaction commits.

## Deployment verification checklist

- [ ] Runtime role is not superuser, table owner, `BYPASSRLS`, or member of a privileged role.
- [ ] Runtime role cannot create/drop/alter tables, truncate tenant data or write the migrations table.
- [ ] Runtime role has only the documented starter table and sequence grants.
- [ ] RLS is enabled and forced on every tenant-owned table.
- [ ] No-context selects return no tenant rows and writes fail.
- [ ] Tenant A cannot read or write tenant B rows.
- [ ] Active tenant members can only perform operations allowed by Laravel policies and database policies.
- [ ] Tenant context is cleared after successful requests, exceptions and rollbacks; connection reuse and concurrent requests are tested.
- [ ] Job workers establish tenant context independently; no inherited HTTP state is assumed.
- [ ] Backup/restore and selected Supabase connection pool mode are separately proven.

## M2 identity and tenant onboarding RLS

After the base starter RLS policies and runtime grants, apply `rls_m2_identity_tenant_policies.sql`. This adds self-owned pending tenant creation, self-owner membership bootstrap, platform verifier read/update permissions, legal-entity tenant scope and restricted onboarding submission/review policies. Platform reviewer memberships are never self-service: provision them out-of-band using `bootstrap_platform_membership.sql` after verifying the staff identity and approval. The app runtime account has SELECT only on `platform_memberships`.

The required M2 execution order is: run Laravel migrations 001–010 through `pgsql_migrations`; apply `rls_app_role_policies.sql`; apply `grant_runtime_role.sql`; apply `rls_m2_identity_tenant_policies.sql`; then run `database/tests/verify_runtime_role_grants.sql`, `database/tests/ci_create_rls_test_role.sql` and `database/tests/tenant_onboarding_negative.sql` on a disposable test database. The runtime app account must never own tables or receive DDL/platform-membership write privileges.

The M2 API only allows the configured active country (`PK` in this starter), requires verified email before token issuance or tenant creation, and creates a tenant in `pending_review`; a platform verifier must approve before the tenant-scoped API will admit it. Tenant creation atomically creates the owner membership, primary legal entity, default branch, stock location, `read_only` branch-access row, terms snapshot, immutable submission and idempotency record. Platform memberships are provisioned out of band using `bootstrap_platform_membership.sql`; the runtime role has SELECT only.

Migration 010 database triggers constrain tenant/legal-entity lifecycle fields and onboarding submission status. Platform-review context and active/effective reviewer membership are both required for reviewer writes. Reviewers can change decision/status/audit fields only; they cannot rewrite application profile snapshots. Owners can resubmit only when the tenant is restricted and its latest review is `request_changes`; country and slug remain unchanged, a new immutable submission is created, and rejection cannot be reopened. Apply and test this overlay only on a disposable PostgreSQL 16 database. Do not bypass the status gate or enable IN/BD on this data plane.


## M3 catalogue migration / RLS / grants

After M0-M2 runtime gates have passed on a disposable PostgreSQL 16 database, apply Laravel migration `2026_12_03_000011_expand_product_catalogue.php` using `pgsql_migrations`. Re-apply the base RLS policy inventory from `rls_app_role_policies.sql` (it includes the complete current tenant table list) and apply the updated `grant_runtime_role.sql` as the database owner/admin. Confirm every M3 tenant-owned table has RLS enabled and forced, runtime grants are limited to the application role, and no table is owned by `clothhub_app`. Do not run these scripts against a production database without a reviewed change window and verified backup.
