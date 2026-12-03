# ClothHub Project Status Dashboard v3.19

**As of:** 4 December 2026  
**SRS:** Master SRS v3.5 - owner-approved; independent domain/country approvals pending.

| Control | Status | Evidence / note |
|---|---|---|
| SRS scope | OWNER-APPROVED | 161 requirements (158 MUST, 3 SHOULD); no scope removed |
| Approved decisions | APPROVED | DEC-001..DEC-024 retained |
| Open-gate action plans | OWNER-AUTHORIZED | All OPEN-GATE-001..017 authorized to proceed; no evidence gate closed |
| Independent role approvals | PENDING | Product Sponsor, Retail Ops, Finance, Security/Privacy, Architecture, QA, Data Migration and country Legal as applicable |
| M0-M3 runtime acceptance | OPEN | Composer/Laravel/PostgreSQL/RLS/PHPUnit/CI evidence still required |
| M4 | BLOCKED | Requires signed M0-M3 exit evidence and M4 entry approval |
| M5-M14 | NOT STARTED / PLANNED | Deliver according to approved milestone roadmap |

Owner approval reference: `OWNER-APPROVAL-2026-12-04` / `SRS-APP-000`.


## v3.19 runtime-gate progression
- CI now runs PHPUnit and API route registration as the restricted `clothhub_app` login.
- Admin migration/DDL commands are separated from app-role requests.
- `RuntimeDatabaseRoleTest`, `verify_ci_runtime_login.sql` and `validate_ci_runtime_role.py` were added.
- Static/offline checks pass locally. Composer, PostgreSQL, PDO drivers and Docker are unavailable in the authoring environment; M0–M3 remain OPEN.
- M4 remains BLOCKED pending runtime evidence and signed entry decision.
