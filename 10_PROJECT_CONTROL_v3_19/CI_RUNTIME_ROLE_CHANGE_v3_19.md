# CI runtime-role correction — v3.19

The M0–M3 workflow previously executed PHPUnit with `DB_USERNAME=postgres`, causing ordinary test requests to use a PostgreSQL superuser that bypasses RLS. This was not acceptable as RLS evidence.

## New CI-only sequence
1. Admin connection applies schema, RLS and grants.
2. Create `clothhub_test_app` NOLOGIN role with narrow explicit grants.
3. Enable `LOGIN` for `clothhub_app` only in the disposable CI PostgreSQL service using `clothhub_ci_test_only`; production `grant_runtime_role.sql` still creates a NOLOGIN role.
4. Grant `clothhub_test_app` membership to `clothhub_app` only inside the ephemeral CI database. `clothhub_app` remains NOINHERIT; tests must explicitly use `SET LOCAL ROLE clothhub_test_app` when required.
5. Connect with `DB_USERNAME=clothhub_app` for the complete PHPUnit suite.
6. Verify role attributes and privileges using both SQL and `RuntimeDatabaseRoleTest`.

The ephemeral password is committed solely as a local disposable CI service credential, alongside the already-disposable service DB password. It must never be copied into `.env` for a non-test environment or reused outside CI. No production credential is included.

## Acceptance
- Default PHPUnit database connection reports both `session_user` and `current_user` as `clothhub_app`.
- `rolsuper`, `rolbypassrls`, `rolcreatedb`, `rolcreaterole` are false.
- No `CREATE` on schema public and no INSERT privilege on migrations.
- App request permissions for products are present.
- The only test-role elevation is explicit `SET LOCAL ROLE clothhub_test_app` inside tests that prove the narrower grants.

## Migration connection separation

The migration rollback/reapply check is a separate workflow step. Its default application connection remains `clothhub_app`; only the explicit `pgsql_migrations` connection uses the ephemeral postgres admin login. PHPUnit contains no migration/admin commands. The API `route:list` step runs with the restricted `clothhub_app` credentials.
