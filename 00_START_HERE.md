# ClothHub v3.19 — Start Here (Current Files Only)

This is the current-files-only project handoff. Superseded handoff snapshots, prior project-control packs and audit-history folders have been omitted. The complete approved product scope is preserved.

## Unified product (owner decision 2026-12-04)

ClothHub and ClothMarket are **one product**. This repository holds the whole platform:

- **Commerce core** — `apps/api` (NestJS + PostgreSQL 16, RLS, migrations 001–088): the serving API; as-built spec `docs/SRS-ClothMarket.md` v1.4.
- **Services API** — `03_CODE/laravel-api` (Laravel + Supabase Postgres + Resend): the v3.19 Laravel implementation governed by this pack; CI-gated by `.github/workflows/m0-foundation.yml`; serves traffic only after M0–M3 gate acceptance.
- **Clients of the same product** — `apps/web-storefront` (customer storefront), `apps/web-admin` (platform admin), `apps/web-dashboard` (shop dashboard), `apps/mobile` (mobile POS), `tests/e2e` (Playwright tiers 1–4).

Product name is **ClothHub** in SRS titles, app titles and docs; the repository folder and code identifiers remain "ClothMarket". The rest of this document (and this pack) governs the ClothHub side of the product; the root `CLAUDE.md` governs the unified repository.

## Binding baseline

- Master SRS v3.5 is the owner-approved scope baseline (161 requirements: 158 MUST / 3 SHOULD; DEC-001..DEC-024).
- Owner approval SRS-APP-000 is recorded on 2026-12-04. Independent legal, finance, security, country and provider approvals remain separate gates where applicable.
- Current project-control authority is `10_PROJECT_CONTROL_v3_19/`.
- The latest available RTM, artifact allocation register and milestone map are v3.16 and remain the current traceability records; no later replacement is recorded in v3.19.

## Read in this order

1. `CLAUDE.md`
2. `VERSION_PRECEDENCE_v3_19.txt`
3. `DOCUMENT_INDEX_v3_19.md`
4. `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/01_Master_SRS_v3_5.docx` (or its PDF)
5. `01_APPROVED_DECISIONS/APPROVED_DECISION_REGISTER.md`
6. `00_AI_AGENT_GUIDE/REQUIREMENT_TRACEABILITY_v3_16.csv` and `REQUIREMENT_ARTIFACT_REGISTER_v3_16.csv`
7. `08_MILESTONE_ROADMAP/M_SERIES_REQUIREMENTS_BRIEF_v3_16.md` and `REQUIREMENT_MILESTONE_MAP_v3_16.csv`
8. `10_PROJECT_CONTROL_v3_19/`

## Immediate next action

Close M0–M3 runtime gates. v3.19 corrects the CI workflow so the full PHPUnit suite uses the restricted `clothhub_app` login rather than PostgreSQL superuser. Attach real hosted CI/PostgreSQL evidence and obtain accountable sign-off. M4 Inventory Ledger/Warehouse remains blocked until M0–M3 runtime/release acceptance and the signed M4 entry decision.

This archive is a source and project-control handoff, not proof that the Laravel/PostgreSQL runtime gates have passed.
