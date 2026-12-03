# ClothHub M0 remediation changelog — v3.8 cumulative baseline

**Date:** 3 December 2026  
**Scope:** Apply the recommendations from the v3.6 static adversarial review while preserving approved decisions DEC-001 through DEC-024.  
**Status:** M0 foundation remediation is partially applied. It is **not passed** and is **not production-ready**. No production Supabase instance was accessed or modified.

> **Historical baseline:** This file records the v3.8 cumulative remediation state. Current CH-AR-001..013 disposition is in `ADVERSARIAL_REMEDIATION_MATRIX_v3_11.md` and `M0_M1_GATE_STATUS_v3_11.md`; later v3.11 source additions supersede earlier “not implemented” statements below.

## Finding disposition

| Finding | v3.6 severity | Remediation in this package | Evidence / remaining gate | Status |
|---|---|---|---|---|
| CH-AR-001 — malformed starter RLS SQL | Critical | Replaced dynamic policy generation with a correctly formatted `NULLIF(current_setting(...), '')::uuid` policy; added the starter RLS table inventory and explicit `ENABLE` + `FORCE ROW LEVEL SECURITY`. | Static inventory validation passes. Must execute `rls_app_role_policies.sql` against disposable PostgreSQL 16. | Patched; runtime proof pending |
| CH-AR-002 — Sanctum morph key incompatible with UUID users | High | Added a repository-owned `personal_access_tokens` migration using `uuidMorphs('tokenable')`; documented not to publish the stock Sanctum migration. | Feature test covers UUID token issue, bearer use, scope and revocation; must run on PostgreSQL with locked dependencies. | Patched; runtime proof pending |
| CH-AR-003 — tenant outbox omitted from RLS | High | Added `outbox_messages` and `idempotency_keys` to starter RLS inventory; `outbox_messages.tenant_id` is non-null and FK-bound to tenants. | Static inventory passes. System-wide events must use a separate reviewed system outbox and worker role. | Patched for tenant outbox |
| CH-AR-004 — session/transaction RLS context contradiction | High | Adopted transaction-local `set_config(..., true)` in ADR-001; request middleware wraps the entire tenant request in a transaction and clears context before commit; TenantContext is scoped. | Feature test covers success and exception cleanup; concurrency, connection reuse, streaming, worker lifecycle and cleanup-failure proof remain required in PostgreSQL CI. | Implemented; runtime proof pending |
| CH-AR-005 — offline API contract divergence | High | Added OpenAPI 3.1 JSON as canonical `/api/v1/sync/*` contract and aligned Markdown with sequence, payload version, idempotency, hash, quota lease, signature, cursor and result-state semantics. | JSON/static validator passes. Server controllers/DTOs, RFC 8785 implementation, signature verification and generated clients are not implemented. | Contract canonicalized; protocol implementation open |
| CH-AR-006 — incomplete offline local schemas | High | Expanded mobile SQLite and desktop PostgreSQL schemas to the same table/column inventory, covering sale/tender snapshots, lease lines, sequence outbox, batches, cursor state, conflicts and receipt jobs. | SQLite end-to-end cash-sale smoke test passes; PostgreSQL schema execution and both database migration/upgrade tests remain open. | Expanded; mobile SQLite proof passes |
| CH-AR-007 — cross-branch/entity/product relational gaps | High | Added full reference-schema composite-constraint overlay and negative SQL cases for mismatched branch, legal entity, product/variant, device/register, stock and accounting references. | Static table/RLS coverage validation passes. Execute overlays and negative cases on a clean disposable PostgreSQL database; populated data needs a preflight audit before migration. | SQL added; runtime proof pending |
| CH-AR-008 — missing auth/RLS/sync tests and CI | High | Added UUID Sanctum, request-context and least-privilege RLS tests; added static/offline and PostgreSQL CI jobs; added a Python validator and SQLite cash-sale test. PHPUnit now explicitly includes the Integration suite. | Python tests, PHP lint, JSON and workflow YAML checks pass locally. CI still requires a committed `composer.lock` and a working PHP 8.4/PostgreSQL 16 runner. | Harness added; CI not run |
| CH-AR-009 — product list not explicitly authorized | Medium | Added `viewAny` policy and controller authorization, backed by an explicit bootstrap role allow-list. | Full permission catalogue and branch/store-level grants remain part of the authorization implementation. | Starter patched |
| CH-AR-010 — country/control-plane topology incomplete / misleading env | Medium | Removed unused control-plane DB connection and unused `CONTROL_DB_*` settings so the single-country dev scaffold does not imply routing exists. | Country data-plane routing, global identity mapping, onboarding and tenant-membership provisioning remain architecture/implementation gates. | Misleading setting removed; topology open |
| CH-AR-011 — quantity precision divergence | Medium | Standardized the scaffold baseline: cloud PostgreSQL `NUMERIC(18,4)`, local signed integer scaled by 10,000, API decimal strings. Added checks for reserved and available quantities. | Product owner must confirm fractional unit-of-measure requirements and rounding semantics before production. | Baseline aligned; business confirmation open |
| CH-AR-012 — posted journal balance is not a DB invariant | Medium | No accounting posting implementation was added in this foundation pass. | Implement journal posting in the accounting domain with immutable posted entries, database-backed balance enforcement and reversal workflow; add concurrency and period-close tests. | Deferred to accounting vertical slice |
| CH-AR-013 — capacity targets lack performance proof | Medium | No unsupported performance claim added. | Translate approved growth targets into load profiles and run measured inventory/POS/order/read and sync tests before capacity sign-off. | Deferred to performance gate |

## Additional security boundaries made explicit

- Starter RLS policies deliberately allow self-read of a tenant membership, not arbitrary membership mutation. Tenant creation and membership administration need a dedicated, reviewed provisioning path; do not add broad permissive policies to make onboarding work.
- Global identity/token/framework tables are outside tenant RLS in this one-country starter. The multi-country global identity and country routing design remains open.
- Tenant outbox workers must set a verified tenant context per job. No implicit cross-tenant or `BYPASSRLS` worker policy is supplied.
- The reference full-schema RLS overlay is separate from the starter Laravel schema and must be applied only after the reference schema and semantic constraint overlay.
- Offline signature and payload canonicalization are a contract, not a completed security implementation. Do not accept signed offline commands until Ed25519 key lifecycle, revocation, canonicalization and server-side verification are implemented and tested.

## Validation executed in the authoring environment

| Check | Result | Notes |
|---|---|---|
| `python tools/validate_m0_artifacts.py` | PASS | OpenAPI paths/result states, mobile/desktop schema table and column parity, tenant-table RLS inventory, PHPUnit Integration suite registration and starter outbox RLS coverage. |
| `python tools/test_offline_sqlite.py` | PASS | In-memory SQLite schema, offline cash sale, tender reconciliation, quota decrement, receipt job, sync state/conflict, sequence uniqueness and branch/location FK checks. |
| PHP syntax lint | PASS — 45 PHP files | `find 03_CODE/laravel-api -name '*.php' -print0 | xargs -0 -n1 php -l`. |
| Composer manifest JSON parse | PASS | Valid JSON only; `composer validate` was not run because Composer is unavailable here. |
| OpenAPI JSON parse | PASS | Parsed with Python `json`. |
| GitHub Actions YAML parse | PASS | Parsed with PyYAML; this is syntax validation, not a hosted CI run. |
| PostgreSQL / RLS / reference SQL | NOT RUN | `psql`, Docker/Podman and PHP `pdo_pgsql` are unavailable in the authoring environment. |
| Laravel runtime / PHPUnit | NOT RUN | No Composer executable or `vendor/` dependencies; PHP lint does not prove framework behavior. |

## Required next actions before M0 can be declared complete

1. On PHP 8.4 + Composer 2, run `composer update --no-interaction --prefer-dist` once in `03_CODE/laravel-api`, review and commit the resulting `composer.lock`. CI uses `composer install` only.
2. Run `.github/workflows/m0-foundation.yml` on a disposable PostgreSQL 16 database and correct every migration, policy, SQL overlay or test failure. Do not use production credentials.
3. Extend RLS tests to cover concurrent requests, connection pool reuse, tenant jobs, rollback after nested failures and cleanup/connection-discard behavior.
4. Implement server-side sync command ingestion, RFC 8785 canonicalization, Ed25519 signature verification/key revocation, idempotency and quota reconciliation before enabling sync routes.
5. Design and test tenant creation/membership administration with least-privilege provisioning permissions; current RLS policy is intentionally self-read-only for memberships.
6. Confirm quantity scale/unit-of-measure rules, data residency/provider choices and country-specific identity/payment/courier/legal gates.
7. Keep M2+ product vertical slices blocked until M0 PostgreSQL CI and M1 Laravel runtime verification pass. Accounting posting and load/capacity proof remain later mandatory gates.

**No commit hash or hosted CI run is claimed in this generated handoff.**


## v3.10 adversarial follow-up

See `../../CHANGELOG_v3_10_Adversarial_Fixes.md` and `ADVERSARIAL_REMEDIATION_MATRIX_v3_10.md`. The offline Word/PDF examples now align to OpenAPI v1. Accounting posting overlay 006 was hardened for function ownership/locking/column privileges and prohibits in-place reversal. Queue job context tests cover exception cleanup. PostgreSQL/Composer/PHPUnit/k6/cryptographic runtime proofs remain open.


## Superseded by v3.11 source closure pass

This file is a historical cumulative baseline. Its earlier statements that signed-batch verification and journal posting/reversal were not implemented are superseded by `ADVERSARIAL_REMEDIATION_MATRIX_v3_11.md`, `IMPLEMENTATION_PRECEDENCE_v3_11.txt`, and `CHANGELOG_v3_11_Adversarial_Closure.md`. v3.11 adds a restricted canonical-JSON + Ed25519 verifier, exact PHP quantity/UOM primitives, `PostJournal`/`ReverseJournal` reference actions and overlay 007. Durable sync ingestion/device lifecycle/native clients and the full Finance module remain incomplete. M0/M1 still require real Composer, Laravel/PHPUnit and PostgreSQL 16 execution evidence.
