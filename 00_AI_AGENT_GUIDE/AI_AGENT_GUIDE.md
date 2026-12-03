# ClothHub AI Agent Guide — v3.19

## Binding authority

Use the root `CLAUDE.md`, `VERSION_PRECEDENCE_v3_19.txt`, Master SRS v3.5, approved decisions, v3.16 requirement/milestone traceability records, and `10_PROJECT_CONTROL_v3_19/` as the controlling handoff. Preserve all 161 requirements and DEC-001..024. Do not silently resolve any of the 17 open gates.

## Immediate assignment

Close M0–M3 runtime gates. Do not begin M4. The v3.19 workflow must run normal PHPUnit and application traffic as the restricted `clothhub_app` database login, never PostgreSQL superuser. Use the administrative PostgreSQL connection only for schema/migration and explicitly separated fixture setup. Confirm the role properties with `RuntimeDatabaseRoleTest` and `verify_ci_runtime_login.sql`.

## Runtime evidence required

Run the workflow with Composer 2, PHP 8.4 and PostgreSQL 16; generate/review and commit `composer.lock`; run migrations, RLS/grants and negative SQL; run the complete PHPUnit suite; attach the commit SHA, workflow run ID, migration output, route-list output, test summary and SQL evidence to the v3.19 registers. Source/static checks are not runtime proof.

## Status discipline

Use the statuses in `10_PROJECT_CONTROL_v3_19/`. M0–M3 remain OPEN until evidence and accountable acceptance exist. M4 remains BLOCKED until all M0–M3 gates close and the M4 entry decision is signed. Never fabricate test outcomes, approvals or provider/legal decisions.
