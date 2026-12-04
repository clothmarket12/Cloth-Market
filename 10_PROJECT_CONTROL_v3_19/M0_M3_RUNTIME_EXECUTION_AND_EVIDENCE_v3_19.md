# M0–M3 runtime execution and evidence — v3.19

**Status:** OPEN. This file defines the exact next execution action; it is not proof of test completion.

## Local environment inspected on 4 December 2026
- PHP CLI 8.4.24 is available.
- Composer 2 is unavailable.
- PostgreSQL client/server are unavailable.
- Docker/Podman are unavailable.
- PHP PDO has no installed PostgreSQL or SQLite drivers.
- DNS resolution for getcomposer.org and repo.packagist.org failed.
- The static/offline test suite and PHP lint ran successfully; see `LOCAL_CHECK_RESULTS_v3_19.txt`.

## Critical CI runtime identity
The complete PHPUnit suite MUST connect using `DB_USERNAME=clothhub_app`, not `postgres`. CI provisions this as an ephemeral LOGIN on its disposable PostgreSQL service only. Production `grant_runtime_role.sql` remains NOLOGIN and production credentials remain secret-managed. The role is NOINHERIT, non-owner, non-superuser and NOBYPASSRLS. CI grants it membership in `clothhub_test_app` only so targeted tests can explicitly `SET LOCAL ROLE clothhub_test_app`; the extra grants do not leak into normal sessions because NOINHERIT remains set.

The workflow includes `verify_ci_runtime_login.sql` and `RuntimeDatabaseRoleTest` to assert the default session/current user, role attributes, no schema CREATE, no migrations writes and required runtime permissions. Admin operations are isolated: the postgres service account provisions schema/RLS/roles; migration rollback/reapply is a separate step using only the `pgsql_migrations` connection; API route-list and PHPUnit use `clothhub_app`.

## Exact execution order
1. Generate and review `composer.lock` with Composer 2 in the repository; commit it. CI uses only `composer install` against the lockfile.
2. Run `.github/workflows/m0-foundation.yml` on a clean branch.
3. Require the static/offline job and PostgreSQL 16 integration job to pass.
4. Inspect role-preflight output: `session_user=current_user=clothhub_app`; `rolsuper=false`, `rolbypassrls=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolinherit=false`; no CREATE on public and no INSERT on migrations.
5. Require all migrations, RLS/grants SQL, onboarding negative SQL, catalogue negative SQL, full-reference overlays 004–007, desktop offline schema and semantic/accounting negative SQL to pass with `ON_ERROR_STOP=1`.
6. Require route registration and full PHPUnit on the restricted runtime account. Explicit `SET LOCAL ROLE clothhub_test_app` is permitted only inside narrow targeted isolation tests.
7. Attach commit SHA, workflow run ID/URL, PHP/Composer/PostgreSQL versions, SQL exit logs, PHPUnit totals/failures/skips, role assertion output and reviewer approval to `M0_M3_GATE_EVIDENCE_REGISTER_v3_19.csv`.
8. Execute media provider acceptance for object storage, access URLs, scanning, video 15–60 seconds, 720p transcode, YouTube verification, public/private indexes and asset access.
9. Obtain Engineering, QA and relevant Product/Security domain sign-offs for each milestone.

## Milestone exits
- **M0:** reproducible lock/install, RLS, least privilege, grants, UUID auth, offline primitives, signed payload verification, idempotency/outbox, accounting overlays and negative database tests.
- **M1:** Laravel boot, API routes, health/readiness/meta, middleware, error envelope, throttling, OpenAPI parity and all PHPUnit paths.
- **M2:** identity/recovery/verification/MFA, tenant lifecycle, branch/location bootstrap, platform review/resubmission, RBAC/maker-checker under the restricted role.
- **M3:** catalogue CRUD, apparel attributes, variants, barcodes, price books, media processing, public/private behavior, migrations/RLS and rollback.

## M4 remains blocked
Do not implement inventory ledger writes until all M0–M3 runtime gates pass, evidence is recorded, high/critical defects are dispositioned, and `M4_ENTRY_DECISION_TEMPLATE_v3_19.md` is signed by Product, Retail Operations, Finance, Engineering, Security and QA.

## Hosted CI execution record — 4 December 2026 (evidence attached; gates remain OPEN pending reviewer sign-off)

- Evidence record ID: M0M3-CI-2026-12-04-7c4d463
- Milestone or OPEN-GATE ID: M0, M1, M2, M3
- Requirement IDs covered: M0-M3 runtime-gate battery per `m0-foundation.yml`
- Git commit SHA: `7c4d463` (manifest-regenerated head after the seeding reconciliation and negative-SQL fixes)
- Branch / repository: `master`, github.com/clothmarket12/Cloth-Market
- Workflow name and run ID/URL: "ClothHub services-api M0-M3 gates" — dispatch run https://github.com/clothmarket12/Cloth-Market/actions/runs/47273730943 and push run https://github.com/clothmarket12/Cloth-Market/actions/runs/47273729563 — both SUCCESS
- Environment / region / runtime versions: GitHub-hosted Linux runner; PostgreSQL 16 service container; PHP 8.4 (setup-php); Composer install against the committed lockfile
- Database name (disposable/test only): disposable CI service database `postgres` + throwaway `clothhub_ref` / `clothhub_desktop`
- Runtime DB role and observed role flags: `clothhub_app` — `verify_ci_runtime_login.sql` asserts session_user = current_user = clothhub_app with `rolsuper=false`, `rolbypassrls=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolinherit=false`; RuntimeDatabaseRoleTest re-asserts in-suite
- Commands executed and exit codes: all workflow steps exit 0, including `psql ... ON_ERROR_STOP=1` provisioning and `vendor/bin/phpunit`
- Test count / passed / failed / skipped: PHPUnit 42 tests, 277 assertions, 0 failures, 0 errors
- Migration and rollback result: `migrate:fresh` → `migrate:rollback` → `migrate` round-trip via `pgsql_migrations` only — pass
- Security/tenant-isolation result: RlsTenantIsolationTest (no-context, cross-tenant outbox/product rejects), tenant_onboarding_negative (6 PASS), catalogue_constraints_negative (7 PASS), full-reference semantic/accounting negatives (8 PASS) — all pass
- API/OpenAPI/route parity result: `route:list --path=api/v1` boots as clothhub_app (49 routes); OpenAPI parity validator PASS (static job)
- Performance/device/provider evidence (where applicable): not applicable to M0-M3 runtime gate
- Evidence artifact paths/URIs: workflow logs at the run URLs above; `M0_M3_GATE_EVIDENCE_REGISTER_v3_19.csv` (rows updated); `LOCAL_CHECK_RESULTS_v3_19.txt` (regenerated from a real local run: PG16 docker replica, PHPUnit 42/42, all SQL batteries)
- Defect IDs and severity: three defects fixed during this gate cycle and recorded in `CHANGELOG_v3_19_Runtime_Gate_Progress.md` (permission-config dotted-key lookup, platform_review GUC ordering vs SELECT … FOR UPDATE, tenants_owner_resubmit policy over-restriction) plus the reference-schema composite-unique gap
- Residual risks / exceptions: local dev `.env` rate-limit/timezone values differ from CI parity; `throttle:api` applied twice to tenant-scoped routes (each request consumes two hits) — flagged for a SYS5 sweep; DeepSeek token revocation remains an owner action
- Reviewer name and role: PENDING (Engineering, QA, Product/Security per milestone)
- Decision: PASS / FAIL / CONDITIONAL / NOT RUN: **NOT YET REVIEWED** — evidence attached only; no gate closure claimed
- Conditions and expiry/retest date: to be set by reviewers
- Signature/e-sign reference and approval date: PENDING
