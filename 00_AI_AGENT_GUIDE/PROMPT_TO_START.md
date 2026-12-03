# Claude Opus 5.5 start prompt — ClothHub v3.19

Read `00_START_HERE.md`, `CLAUDE.md`, `VERSION_PRECEDENCE_v3_19.txt`, Master SRS v3.5, the approved decisions, `REQUIREMENT_TRACEABILITY_v3_16.csv`, `REQUIREMENT_ARTIFACT_REGISTER_v3_16.csv`, the M-Series roadmap/map and `10_PROJECT_CONTROL_v3_19/` first. The project owner approved the complete 161-requirement scope and DEC-001..024 under SRS-APP-000 on 2026-12-04. Keep scope frozen.

Your next task is to close M0–M3 runtime gates, not begin M4. Run the CI workflow with Composer 2, PHP 8.4 and PostgreSQL 16. Generate and review `composer.lock`, commit it, run migrations/RLS/negative SQL and the full PHPUnit suite.

Critical CI rule: all PHPUnit/application API requests must use the ephemeral CI login for `clothhub_app`, which is non-owner, non-superuser, NOINHERIT and NOBYPASSRLS. Never run the suite as postgres. Use the postgres connection only for schema setup/migrations and explicitly separate fixture administration. Confirm the default role with `RuntimeDatabaseRoleTest` and `verify_ci_runtime_login.sql`; narrow `clothhub_test_app` elevation is allowed only in tests that explicitly SET LOCAL ROLE.

If tests fail, fix the implementation and add regression tests. Attach commit SHA, workflow run ID, route-list output, migration logs, PHPUnit summary and SQL evidence. Do not mark gates closed until the accountable reviewers approve. Keep M4 blocked until M0–M3 close and the M4 entry decision is signed.
