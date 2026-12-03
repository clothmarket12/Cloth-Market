# Claude Code Instructions — ClothHub v3.19 (unified repository)

## One product, one repository
1. ClothHub and ClothMarket are THE SAME product (owner decision, 2026-12-04). The unified product name is **ClothHub**; the repository folder/codebase identifiers remain "ClothMarket". Use ClothHub in SRS titles, app titles, user-visible branding and docs; code identifiers, package names and fixtures are unchanged.
2. Two backends serve side by side under this one product identity:
   - **Commerce core** — `apps/api` (NestJS 10 + TypeORM + PostgreSQL 16, migrations 001–088, FORCE RLS): the serving API for POS, orders, returns, billing, loyalty, marketplace, webhooks, reports. Its as-built specification is `docs/SRS-ClothMarket.md` v1.4.
   - **Services API** — `03_CODE/laravel-api` (Laravel + Supabase Postgres + Resend): the v3.19 services API, tracked and CI-gated; it serves traffic only after it passes the same evidence bar (PHPUnit with `DB_USERNAME=clothhub_app`, RLS proofs, M0–M3 gate acceptance).
3. The five client surfaces (`apps/web-storefront`, `apps/web-admin`, `apps/web-dashboard`, `apps/mobile`, `tests/e2e`) belong to the same product and must stay consistent with both backends where contracts overlap (SYS5-XSYS-* findings).

## Binding authority
1. Read `00_START_HERE.md`, `VERSION_PRECEDENCE_v3_19.txt`, `10_PROJECT_CONTROL_v3_19/`, Master SRS v3.5, DEC-001..024, the RTM and M0–M14 roadmap before changing source.
2. Master SRS v3.5 is owner-approved through SRS-APP-000 dated 2026-12-04. Preserve 161 requirements (158 MUST, 3 SHOULD), full product scope and all approved decisions.
3. Independent legal, finance, security, QA, country and provider approvals remain pending until evidence and actual authorized sign-offs exist.
4. OPEN-GATE-001..017 are owner-authorized for closure work but remain open until evidence and accountable approval are recorded.

## Immediate sequence
1. Keep scope frozen; use formal change control for additions/removals.
2. Unification (owner-mandated 2026-12-04): ClothHub branding in app titles/docs, Laravel subtree tracked + CI-gated, manifest/checksum regeneration — in progress; see `CHANGELOG_v3_19_Runtime_Gate_Progress.md`.
3. Close M0–M3 runtime gates with the v3.19 CI workflow (`.github/workflows/m0-foundation.yml`) and gate runbook.
4. PHPUnit MUST use `DB_USERNAME=clothhub_app`, never `postgres`. The database admin/migration account may be used only for schema setup and fixture administration.
5. Confirm the SQL and PHPUnit assertions prove a non-owner, non-superuser, NOBYPASSRLS runtime connection. Explicit test-role elevation is allowed only via `SET LOCAL ROLE clothhub_test_app` in targeted isolation tests.
6. Attach commit-linked hosted CI logs, PostgreSQL evidence and PHPUnit results to the evidence register.
7. Keep M4 blocked until M0–M3 are accepted and the M4 entry decision is signed.
8. Fix the SYS5 (v5) audit findings after unification; 63 findings (4 Critical / 13 High / 20 Medium / 26 Low) in `audit-artifacts/system-findings-v5.json`.

## No false completion
Source presence and static checks are not runtime proof. Do not mark gates or requirements RUNTIME_TESTED, INTEGRATION_TESTED or RELEASE_ACCEPTED without actual evidence and reviewer sign-off. Never fabricate signatures, provider/legal approvals, benchmark results or test outcomes. The pack's own evidence snapshots (`LOCAL_CHECK_RESULTS_v3_19.txt`) must be regenerated from the current tree before they are cited.
