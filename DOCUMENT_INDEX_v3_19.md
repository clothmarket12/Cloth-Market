# ClothHub v3.19 — Current Document Index

## Unified product (owner decision 2026-12-04)

ClothHub and ClothMarket are one product; the unified product name is **ClothHub** (repository/code identifiers remain "ClothMarket"). Both backends serve side by side: `apps/api` (NestJS commerce core, as-built spec `docs/SRS-ClothMarket.md` v1.4) and `03_CODE/laravel-api` (Laravel services API, governed by this pack). The root `CLAUDE.md` governs the unified repository; this index covers the ClothHub pack.

## Authority

- **Product scope:** `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/01_Master_SRS_v3_5.docx` and PDF. This is the approved baseline with 161 requirements (158 MUST / 3 SHOULD).
- **Product decisions:** `01_APPROVED_DECISIONS/APPROVED_DECISION_REGISTER.md` (DEC-001..DEC-024).
- **Open gates and current execution state:** `10_PROJECT_CONTROL_v3_19/OPEN_GATE_ACTION_TRACKER_v3_19.csv`, `M0_M3_GATE_STATUS_v3_19.md` and `PROJECT_STATUS_DASHBOARD_v3_19.md`.
- **Requirement traceability:** `00_AI_AGENT_GUIDE/REQUIREMENT_TRACEABILITY_v3_16.csv` (161 rows) and `REQUIREMENT_ARTIFACT_REGISTER_v3_16.csv`.
- **Milestone authority:** `08_MILESTONE_ROADMAP/M_SERIES_REQUIREMENTS_BRIEF_v3_16.md` and `REQUIREMENT_MILESTONE_MAP_v3_16.csv` (latest available milestone allocation; v3.19 controls supersede any older gate/status wording).
- **Implementation sequencing:** `00_AI_AGENT_GUIDE/IMPLEMENTATION_PLAN_v3_16.md`, read together with the v3.19 project controls.
- **Current CI/runtime-gate change:** `10_PROJECT_CONTROL_v3_19/CI_RUNTIME_ROLE_CHANGE_v3_19.md` and `.github/workflows/m0-foundation.yml`.

## Read order

Start with `00_START_HERE.md`, `CLAUDE.md` and `VERSION_PRECEDENCE_v3_19.txt`, then the Master SRS, approved decisions, RTM/roadmap and `10_PROJECT_CONTROL_v3_19/`.

## Status boundary

M0–M3 remain OPEN pending real runtime/release evidence and accountable acceptance. Static source checks do not close these gates. M4 remains BLOCKED until M0–M3 are accepted and the M4 entry decision is signed.
