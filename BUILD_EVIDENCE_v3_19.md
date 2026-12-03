# ClothHub v3.19 build evidence

**Date:** 4 December 2026  
**Baseline:** Owner-approved Master SRS v3.5 / SRS-APP-000; 161 requirements, 24 approved decisions.

## Source change

The v3.18 workflow's PHPUnit step used PostgreSQL `postgres`, which would bypass RLS. v3.19 changes the default PHPUnit and API route-registration connection to an ephemeral CI login for `clothhub_app`. This role is non-owner, non-superuser, NOINHERIT, NOBYPASSRLS and lacks schema CREATE and migrations write privileges. It receives `clothhub_test_app` membership only in the disposable CI database for targeted explicit `SET LOCAL ROLE` tests. A new SQL preflight and PHPUnit feature test verify the effective role and privilege boundary.

Admin operations are separated: schema setup/RLS/roles use the service admin connection; migration rollback/reapply has its own migration-only connection; PHPUnit and route-list use the restricted runtime login.

## Local checks actually executed

- M0/M1/M2/M3 static validators.
- API/OpenAPI source parity validator.
- SQL lexical balance validator.
- Adversarial remediation, quantity-contract and v3.18 project-control validators.
- New restricted CI runtime-role workflow validator.
- Offline SQLite sale/tender/quota/replay/restart-durability test.
- Exact quantity/UOM PHP test.
- Ed25519 signature/tamper PHP test.
- Product variant matrix PHP test.
- GitHub Actions workflow YAML parse.
- PHP syntax lint for all Laravel source/test PHP files (134 files).

All above local checks passed. Exact console output is in `10_PROJECT_CONTROL_v3_19/LOCAL_CHECK_RESULTS_v3_19.txt`.

## Runtime checks not run

This authoring environment has PHP 8.4.24 but no Composer, PostgreSQL client/server, Docker/Podman, `pdo_pgsql`, or `pdo_sqlite`. DNS resolution for getcomposer.org and repo.packagist.org failed. `composer.lock` is not present. Therefore Composer dependency installation, Laravel boot/Artisan, PHPUnit, PostgreSQL 16 migrations/RLS/grant/negative SQL and hosted CI have **not** been executed.

## Status

M0, M1, M2 and M3 remain **OPEN** for runtime/release acceptance. M4 remains **BLOCKED** pending those gates, evidence attachment and signed M4 entry decision. This evidence does not claim any external legal/provider/finance/security sign-off.
