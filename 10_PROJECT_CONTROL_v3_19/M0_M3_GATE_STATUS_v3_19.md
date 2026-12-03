# ClothHub M0–M3 runtime gate status — v3.19

**As of:** 4 December 2026  
**Project baseline:** Owner-approved Master SRS v3.5 (SRS-APP-000); scope remains frozen at 161 requirements and DEC-001..024. ClothHub and ClothMarket are one product (unified 2026-12-04); this pack governs the ClothHub side and the root `CLAUDE.md` governs the unified repository.

## Gate status

| Milestone | Source/static status | Runtime status | Blocking evidence |
|---|---|---|---|
| M0 — security/database/offline | Source and static checks present/passing | **OPEN** | Composer lock/install; PostgreSQL 16 migrations/overlays; restricted-role grants/RLS; offline server ingestion and device lifecycle runtime tests. |
| M1 — Laravel API | Source/static checks present/passing | **OPEN** | Laravel boot, route:list, PHPUnit/HTTP tests, readiness/liveness, CI on restricted runtime connection. |
| M2 — identity/tenant | Source/static checks present/passing | **OPEN** | UUID Sanctum, tenant onboarding/review/resubmission and RBAC/maker-checker tests under restricted role; PostgreSQL constraints/triggers. |
| M3 — product catalogue | Source/static checks present/passing | **OPEN** | PostgreSQL/RLS, Laravel/PHPUnit, object storage/media scanning/transcoding/YouTube verification and public/private channel acceptance. |

## Environment result

This execution session has PHP 8.4.24 but has no Composer, `psql`, PostgreSQL server, Docker/Podman, `pdo_pgsql` or `pdo_sqlite`. DNS resolution for getcomposer.org and repo.packagist.org failed. Therefore Composer/Laravel/PHPUnit/PostgreSQL execution was not possible.

Local static/offline checks were executed directly and passed; see `LOCAL_CHECK_RESULTS_v3_19.txt`.

## Corrected CI security proof

The previous workflow ran PHPUnit using the PostgreSQL superuser. v3.19 corrects this: PHPUnit connects as `clothhub_app`, which is a non-owner, non-superuser, `NOBYPASSRLS`, `NOINHERIT` runtime role. Only the disposable CI database enables LOGIN with a test-only password and grants membership in `clothhub_test_app` so targeted isolation tests may explicitly `SET LOCAL ROLE`. A new psql verifier and PHPUnit feature test assert the default role, session user, RLS attributes, no schema CREATE, no migrations writes and required product privileges. The migration rollback/reapply action is isolated in its own step: the app connection remains clothhub_app while only pgsql_migrations connects as the ephemeral admin role. Production provisioning remains secret-managed; the test password is ephemeral and CI-only.

## M4 decision

**M4 remains BLOCKED.** Continue M0–M3 runtime closure and attach commit-linked hosted CI artifacts. Do not implement stock-ledger writes before all four milestones pass and the M4 entry decision is signed.
