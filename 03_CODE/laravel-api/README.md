# ClothHub Laravel API Starter Scaffold

This is a staged Laravel 13/PHP 8.4 implementation scaffold, not a complete SaaS implementation. It contains M1 API foundation, a partial M2 identity/tenant onboarding slice and the v3.13 M3 product catalogue/variant source slice. M0–M3 runtime/release gates remain open; use the package gate matrix and build evidence. The v3.14 packaging audit restores the required `.env.example` bootstrap template; it contains placeholders only and no credentials.

## Prerequisites

- PHP 8.4 (Laravel 13 requires PHP 8.3+)
- Composer 2.x
- PostgreSQL 16+ recommended for local development (validate the selected Supabase Postgres version before deployment)
- PHP extensions required by Laravel plus `pdo_pgsql`, `openssl`, `mbstring`, `fileinfo`, `ctype`, `curl`, `dom`, `filter`, `hash`, `pcre`, `session`, `tokenizer`, `xml`

## Setup

```bash
cp .env.example .env
composer install
php artisan key:generate
# Configure DB_MIGRATION_* with a separate DDL-capable migration role.
# The default DB_* credentials remain the restricted clothhub_app runtime role.
php artisan migrate --database=pgsql_migrations
# Apply RLS and runtime grants with an owner/admin credential (see database/reference/README_RLS_PROVISIONING.md).
php artisan serve
```

The initial database migrations include framework session/cache/queue tables. The repository includes its own UUID-compatible Sanctum token migration. Do not publish the stock Sanctum migration over it. The migration account must be distinct from the non-owner, non-BYPASSRLS runtime account; see `database/reference/README_RLS_PROVISIONING.md`.

Issue API tokens server-side for Flutter/Tauri clients using Sanctum. For same-domain first-party browser SPAs, use Sanctum's stateful cookie/CSRF flow, not bearer tokens stored in local storage.

## Current scaffold endpoints

- `GET /api/v1/health` — liveness probe; no database, cache or stateful-session dependency.
- `GET /api/v1/ready` — DB readiness probe.
- `GET /api/v1/meta` — app/build/API version metadata.
- `GET /api/v1/products` (requires Sanctum auth, `X-Tenant-ID`, and active membership)
- `POST /api/v1/products` (creates a private draft product)
- `GET /api/v1/products/{product}` (tenant-scoped lookup; cross-tenant IDs return not found)
- `POST /api/v1/auth/register`, `GET /api/v1/auth/email/verify/{id}/{hash}`, `POST /api/v1/auth/token`, `DELETE /api/v1/auth/token`
- `POST /api/v1/auth/email/verification-notification`, `POST /api/v1/auth/password/forgot`, `POST /api/v1/auth/password/reset`
- `GET /api/v1/me/tenants`, `POST /api/v1/tenants`
- `POST /api/v1/platform/tenants/{tenant}/onboarding-review`
- `POST /api/v1/tenants/{tenant}/onboarding/resubmit`

## Important limitations

- No dependencies are vendored; run Composer install.
- The code is a bootstrap example and must be reviewed, hardened and completed by the coding agent.
- Global identity/control-plane routing and cross-country identity/token mapping are not implemented in this one-country development scaffold. M2 currently enforces PK-only country operation; India/Bangladesh must remain disabled. No misleading unused control-database connection variable is exposed.
- RLS policies must be added and proven using the actual least-privilege database role. Do not run the reference SQL against production.
- Supabase storage, object storage, payments, couriers, accounting, subscriptions, offline sync, AI runtimes and the Flutter/Tauri applications are not complete in this scaffold.
- The API migration set is only a foundation subset. The full schema is described in the specification documents and reference SQL.

## RLS reference

Read `database/reference/README_RLS_PROVISIONING.md` before provisioning database roles. See `database/reference/rls_app_role_policies.sql`; it is not auto-run by Laravel and must only be applied to a disposable development database after provisioning a least-privilege runtime role. The v3.8 M0/M1 overlay uses transaction-local `app.user_id` and `app.tenant_id`; `ResolveTenantContext` wraps the protected request in one database transaction. Run RLS policies from `database/reference/rls_app_role_policies.sql` and test under the non-owner role using `database/tests/ci_create_rls_test_role.sql`. The exact Supabase/PDO pooler topology still requires integration proof.

Verify the provisioned state with `php artisan app:verify-rls` (SYS5-LAR-008): it SELECTs `pg_class`/`pg_roles` as the restricted runtime role and fails loudly when any tenant table lacks RLS enabled+forced, when the runtime role has BYPASSRLS/SUPERUSER, or when `current_user` does not match the configured runtime username. The M0-M3 CI workflow runs this command right after the PHPUnit gate as informational evidence for the gate register.

## Environment hardening

`.env.example` ships `APP_ENV=local` and `APP_DEBUG=false` (SYS5-LAR-007). Generate a unique application key with `php artisan key:generate` — never commit a real `APP_KEY`. `AppServiceProvider` aborts the boot with a clear error when `APP_DEBUG=true` AND `APP_ENV=production`, so debug pages and stack traces can never reach a production deployment even if the environment file is misconfigured.

## Sanctum UUID migration

The repository owns `2026_12_03_000007_create_personal_access_tokens_table.php` and explicitly uses `uuidMorphs("tokenable")`. Do not publish the stock Sanctum migration over this table.

## M1 Laravel foundation

The v3.8 overlay adds API v1 liveness (`GET /api/v1/health`), readiness (`GET /api/v1/ready`),
metadata (`GET /api/v1/meta`), request correlation (`X-Request-ID`), API version response
headers, JSON error envelopes, and authenticated/anonymous API rate limits for application routes.
Operational probe routes are outside the database-backed API throttle: liveness has no database/cache
dependency, while readiness explicitly checks PostgreSQL and returns HTTP 503 when it is unavailable.

### Local bootstrap

1. Use PHP 8.4 and Composer 2 with the extensions required by Laravel 13 and PHPUnit 12.
2. Copy `.env.example` to `.env`; set a real local PostgreSQL development database and a unique `APP_KEY`
   using `php artisan key:generate` after dependencies have been installed.
3. Run `composer install`, `php artisan key:generate`, and `php artisan migrate --database=pgsql_migrations`. Apply the development RLS policies and runtime grants using a database owner/admin credential.
4. Run tests only against a disposable test database. The whole PHPUnit suite connects as the restricted `clothhub_app` runtime role — never `postgres` and never a migration/admin credential (see `../../10_PROJECT_CONTROL_v3_19/CI_RUNTIME_ROLE_CHANGE_v3_19.md`). `phpunit.xml` pins `APP_ENV=testing`, `DB_CONNECTION=pgsql`, `DB_USERNAME=clothhub_app`, `DB_DATABASE=postgres` and `DB_PORT=5432` as defaults so the suite can never silently fall back to `.env` Supabase placeholders; `DB_HOST` and `DB_PASSWORD` come from the CI runner environment (the CI-only disposable password, never a production credential). The `pgsql_migrations` admin connection is used only for schema migrations and reference-SQL provisioning, not for tests. The RLS integration and `TenantApiLeastPrivilegeTest` switch to `clothhub_test_app` via explicit `SET LOCAL ROLE` for their protected assertions (CI-only: `clothhub_app` is granted NOINHERIT membership in `clothhub_test_app`). Then run `php artisan route:list --path=api/v1`, `php artisan test`, and `php artisan about`. Never use a migration/runtime credential against production just to run tests.

The v3.14 audit restored the missing `.env.example` template and added `tools/validate_env_bootstrap.py`. The authoring environment used to prepare this overlay has no Composer binary, `pdo_pgsql`, `psql`,
PostgreSQL server or container runtime. Therefore this README describes commands to run in the target
development/CI environment; it is not evidence that Laravel runtime tests passed here.

Laravel writable paths (`bootstrap/cache`, `storage/framework/*`, `storage/logs`) are tracked with keep markers in this package. The deployment user must own these paths and they must not be web-public except `storage/app/public` when deliberately linked/configured.


### v3.10 follow-up

Read package-root `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/IMPLEMENTATION_PRECEDENCE_v3_10.txt` and `06_ADVERSARIAL_REVIEW/ADVERSARIAL_REMEDIATION_MATRIX_v3_10.md`. The branch permission service enforces `read_only`, `operational`, and `manager` assignment levels. Accounting SQL overlay 006 v1.2 is a restricted reference guard that balances functional-currency amounts and protects posted-journal deletion; it is not the full Finance module. Offline Sync API v1 is the OpenAPI contract; device enrollment/bootstrap/quota/revocation requires a separate API contract.


## M2 identity and tenant onboarding (v3.12 source; runtime gate open)

Migrations `2026_12_03_000009_create_identity_tenant_onboarding.php` and `2026_12_03_000010_create_tenant_onboarding_resubmission.php` add identity/tenant onboarding and database-enforced lifecycle restrictions. Run migrations 001–010 through the `pgsql_migrations` connection, then apply base RLS/grants and `rls_m2_identity_tenant_policies.sql` using an owner/admin identity on a disposable database. The owner cannot set reviewer flags or directly activate tenant/legal-entity status. Platform memberships must be provisioned out of band. Owner resubmission is allowed only after the most recent review requested changes; a rejected application cannot be reopened.

All M2 routes and schemas must remain aligned with `openapi/clothhub_api_v1.json`. Read `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/M2_IDENTITY_TENANT_CONTEXT_v1.md` and `database/reference/README_RLS_PROVISIONING.md`. These routes and tests are source only until migrations, negative SQL and PHPUnit execute on PostgreSQL 16 with a non-owner/non-superuser/NOBYPASSRLS test role. M2 is not complete and does not include the global control plane, cross-country routing, invitation/role-admin UX, MFA/SSO/KYC, platform/customer UI or mobile integration.


## M3 product catalogue and variant source slice (v3.13)

Migration `2026_12_03_000011_expand_product_catalogue.php` adds 13 tenant-owned tables for taxonomy, apparel attributes, localized content, size charts, effective-dated price books, barcodes, print-template definitions and channel listing requests; it also extends product/media metadata. The Laravel API now exposes the M3 catalogue routes listed in `openapi/clothhub_api_v1.json`. Run `python tools/validate_m3_catalogue.py`, `python tools/validate_api_route_parity.py` and `php tools/test_variant_matrix.php` for local static/standalone evidence.

Before release, run migrations 001–011 plus RLS/grants and `database/tests/catalogue_constraints_negative.sql` on disposable PostgreSQL 16; run `ProductCatalogueApiTest`, the full PHPUnit suite, `php artisan route:list --path=api/v1`, and migration 011 rollback/reapply. Do not expose public storefront reads until public/private query isolation, search/index/sitemap/CDN invalidation and media authorization are implemented. Object storage, signed uploads, malware scanning, media probe/transcode and trusted YouTube duration/embeddability verification are not implemented. Product publication must remain fail-closed and clients must never set media state to ready. See `../../02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/M3_PRODUCT_CATALOGUE_IMPLEMENTATION_v3_13.md`.
