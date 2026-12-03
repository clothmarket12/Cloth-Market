SUPERSEDED BY M0_M1_GATE_STATUS_v3_11.md — retained as historical v3.10 snapshot.

# ClothHub M0 / M1 gate status — v3.10

**As of:** 3 December 2026  
**Status:** Source remediation and local static/offline checks completed; M0 and M1 remain OPEN pending actual Composer and PostgreSQL-backed CI evidence.

## M0 — foundation, security and data integrity

| Check | Current status | Evidence / closure requirement |
|---|---|---|
| RLS policy templates | Patched; static checked | Starter policy covers all starter tenant tables including outbox. Full reference RLS inventory validator reports 29 tenant-owned tables covered. Execute both overlays against fresh PostgreSQL 16 databases. |
| Request tenant context | Patched; runtime unproven | Transaction-local `app.user_id` / `app.tenant_id`, membership verification, cleanup and rollback handling. Run lifecycle and connection reuse tests. |
| UUID Sanctum tokens | Patched; runtime unproven | Repository-owned migration uses `uuidMorphs('tokenable')`. Run token issue/auth/revoke feature test. |
| Runtime/migration DB roles | Patched; SQL unexecuted | `pgsql_migrations` for DDL; restricted `clothhub_app` for runtime; explicit session/cache/queue/identity/table/sequence grants. Execute grant SQL and verify no owner/DDL/BYPASSRLS privileges. |
| Offline schema/contract | Static and SQLite checks pass | Mobile/desktop table and column parity; offline sale/tender/quota/sequence/FK tests. Cryptographic device signature verification, canonical JSON hashing and server ingestion still need implementation. |
| Semantic composite constraints | SQL added; execution pending | Apply `004_semantic_composite_constraints_v1.sql` and negative test script against fresh full reference schema. |
| Dependency reproducibility | OPEN | Generate and review `composer.lock` using Composer 2; commit it. CI must only use `composer install`. |
| PostgreSQL integration | OPEN | Run `m0-foundation.yml` with PostgreSQL 16, starter migrations, starter RLS/grants, full reference schema, full RLS, desktop-local schema in its own database and negative SQL tests. |

## M1 — Laravel API runtime foundation

| Check | Current status | Evidence / closure requirement |
|---|---|---|
| API v1 routes and OpenAPI | Source and static validation pass | Run `php artisan route:list --path=api/v1`; compare all response statuses/headers/errors with OpenAPI. |
| Liveness/readiness/meta | Source and tests authored | Liveness excludes throttle and Sanctum stateful session middleware; readiness checks DB and returns 503 on failure. Run PHPUnit including Origin-bearing no-DB liveness test. |
| Request IDs / version headers | Source and tests authored | Validate request UUID handling and headers on success/error paths in PHPUnit. |
| Error envelope | Source and tests authored | Run validation, auth, forbidden, not-found, rate-limit and generic-500 tests; verify no internal exception detail leaks. |
| Rate limiting | Source and tests authored | Verify anonymous IP and authenticated-principal keys with the selected cache/lock store. |
| API under RLS runtime role | Test authored | `TenantApiLeastPrivilegeTest` creates fixtures using the disposable test-owner connection, switches to `clothhub_test_app`, authenticates a UUID Sanctum token, lists/creates a product and rejects a second tenant. Must pass under PostgreSQL. |
| Laravel runtime / PHPUnit | OPEN | Install exact locked dependencies, boot Laravel, route-list, migrate, run complete PHPUnit suite and hosted CI. |

## Commands to close gates

From `03_CODE/laravel-api` in a development/CI environment with PHP 8.4, Composer 2 and PostgreSQL 16:

```bash
composer validate --strict --no-check-publish
# One-time dependency resolution on the implementation branch; review and commit composer.lock.
composer update --no-interaction --prefer-dist
composer install --no-interaction --prefer-dist --no-progress
php artisan route:list --path=api/v1
vendor/bin/phpunit
```

Run `php artisan migrate:fresh --database=pgsql_migrations --force` only against a confirmed disposable database. Apply the starter RLS/grant scripts with the owner/admin credential, run the test-role scripts, then execute the CI workflow. Use a second disposable database for full reference schema/constraint/RLS validation. Never use production Supabase credentials or a live tenant database for these checks.

## Local checks completed in the authoring environment

- `python tools/validate_m0_artifacts.py` — PASS.
- `python tools/validate_m1_foundation.py` — PASS.
- `python tools/test_offline_sqlite.py` — PASS.
- PHP syntax lint — PASS for all PHP files in the current source tree (recounted in `BUILD_EVIDENCE_v3_10.md`).
- Three JSON files parsed — PASS.
- GitHub Actions workflow YAML parsed — PASS (syntax only).

## Not run / not claimed

Composer is unavailable in the authoring environment; no `composer.lock` was generated. PHP `pdo_pgsql`, `psql`, PostgreSQL server and Docker are also unavailable. Therefore Composer validation/install, Laravel boot, route registration, PHPUnit, PostgreSQL migrations, runtime grants, RLS integration, full reference overlays and negative SQL tests have not run. M0 and M1 must remain OPEN until these actual CI results are attached to the project progress ledger.


## v3.9 adversarial finding closure interpretation

Original findings CH-AR-001..013 are reconciled in `ADVERSARIAL_REMEDIATION_MATRIX_v3_10.md`. The v3.10 source includes the queue tenant-context middleware, permission keys/branch grants, expanded relational negative tests, accounting posting guard overlay, exact quantity/UOM contract and capacity profile. Artifact fixes do not substitute for the open Composer/PHPUnit/PostgreSQL/k6 runtime gates or implementation of the future sync and finance services.


## v3.10 adversarial follow-up

The v3.10 follow-up aligns the Word/PDF offline protocol examples to OpenAPI v1, expands queue-context exception cleanup coverage, hardens accounting posting with functional-currency balancing and posted-delete protections, and defaults branch assignments to read-only. These are source/artifact fixes and authored tests only. PostgreSQL 16 SQL execution, Composer install, Laravel boot, PHPUnit, k6, cryptographic device-signature verification and multi-country deployment remain unproven/open. M0 and M1 are still OPEN.
