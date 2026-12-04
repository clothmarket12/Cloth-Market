# ClothHub v3.19 — Runtime Gate Progress

- Preserved owner-approved Master SRS v3.5, 161 requirements and 24 approved decisions.
- Corrected the M0–M3 GitHub Actions PHPUnit step to use the restricted `clothhub_app` login instead of the PostgreSQL superuser.
- Added ephemeral CI-only login provisioning and SQL verification for `clothhub_app`. Production role provisioning remains NOLOGIN/secret-managed.
- Added a PHPUnit feature test asserting session/current user, non-superuser/non-BYPASSRLS attributes, no schema CREATE, no migration writes and expected product privileges.
- Added static validator and gate evidence snapshot.
- Ran all locally available static/offline validators and PHP lint successfully.
- Composer/Laravel/PostgreSQL/PHPUnit/hosted CI remain blocked in this execution environment because Composer, PostgreSQL, Docker, PDO drivers and package DNS/network access are unavailable.
- M0–M3 stay OPEN; M4 stays BLOCKED.

## 2026-12-04 — Unification (owner decision)

- ClothHub and ClothMarket unified as ONE product. Product name: **ClothHub** (SRS titles, app titles, user-visible branding, docs); repository/code identifiers remain "ClothMarket".
- Both backends serve side by side: `apps/api` (NestJS commerce core) stays the serving API; `03_CODE/laravel-api` joins as the tracked, CI-gated services API.
- Root `CLAUDE.md` rewritten to govern the unified repository (both backends, one product); `00_START_HERE.md`, root `README.md`, `docs/SRS-ClothMarket.md` title block and the gate changelog updated.
- ClothHub branding applied across mobile (l10n + Android label + iOS plist), storefront, admin console and shop dashboard, including the e2e tier-3/4 assertions that assert those strings.
- Laravel integration: `composer.lock` generated (Composer 2.10 + PHP 8.5 available locally), `RlsTenantIsolationTest` fixed to assert `clothhub_app` (was `postgres`), `phpunit.xml` pinned to APP_ENV=testing + clothhub_app defaults, `.github/workflows/m0-foundation.yml` created per CI_RUNTIME_ROLE_CHANGE_v3_19, dependabot composer entry added, README role docs aligned.
- SYS5 audit delivered: 63 findings (4 Critical / 13 High / 20 Medium / 26 Low) in `audit-artifacts/system-findings-v5.json`; remediation follows the unification.
- SYS5-SEC-003: the copied `settings.local.json` committed in 3296671 removed from tracking and gitignored.
- `SHA256SUMS_CURRENT_ONLY_v3_19.txt` and `PACKAGE_MANIFEST_CURRENT_ONLY_v3_19.csv` regenerated against the actual tree (including the now-existing m0-foundation.yml).
- Gate status unchanged: M0–M3 OPEN, M4 BLOCKED — runtime evidence still requires hosted CI execution and accountable sign-off (GitHub Actions billing remains an owner-side item).

## 2026-12-04 — e2e demo-data repair and full local shard run (green)

- Root cause chain behind the local e2e failures: the 2026-12-03 manual restore had drifted the demo tenant's uuid (breaking every FK write keyed to the canonical id) AND stripped the demo tenant's seeded children.
- Migration 090 (`090_demo_tenant_id_repair.sql`): slug-swap remap of the demo tenant onto its canonical id `11111111-1111-4111-8111-111111111111` — all tenant FKs are ON UPDATE NO ACTION, so the free-slug → canonical row → repoint 30 child tables → delete-old sequence is used; idempotent no-op on fresh databases.
- Migration 091 (`091_demo_seed_repair.sql`): re-seeds the demo catalog (products/variants/barcodes incl. the M-08 EAN-13 `8964001234567`), the Lahore shipping zone, the 049 courier catalog (tcs enabled, leopard disabled) and the demo owner role assignment — verbatim copies of the original idempotent 003/007/023/049 seeds.
- e2e harness hardening: `TENANT_NS` normalized with `.toLowerCase()` (a shard namespace like `-fullN` violated the tenants.slug CHECK `^[a-z0-9-]{3,30}$`); the API and the suite both load the repo-root `.env` so the dev-admin token always matches (an earlier local run override with a CI token 403'd every admin check — environment mistake, not a product defect).
- Local verification: 4-shard e2e run fully green — 148 + 173 + 148 + 154 = 623 checks passed, 0 failed, no crashes (shard 2's earlier crash was collateral of the 403 cascade and is gone).
- Static battery re-run green on the final tree (all PASS; run via `PYTHON_BIN="C:/Users/myyou/AppData/Local/Programs/Python/Python311/python.exe" bash tools/run_static_m0_m3.sh` — the `py` launcher does not pass script arguments under this shell).
- Commits: `13cb5ce` (e2e namespace + migration 090), `0f15638` (migration 091). Gate status unchanged: M0–M3 OPEN, M4 BLOCKED — hosted CI execution (GitHub Actions billing, owner-side) and accountable sign-off are still required before any gate closure claim.

## 2026-12-04 — Credential history purge (owner-approved), e2e fixture root cause fixed in CI, Laravel PG gate first full battery

- **Security (full history)**: the only remaining finding was the REAL leaked DeepSeek token (`ANTHROPIC_AUTH_TOKEN`, `.claude - Copy - Copy/settings.local.json:4`, commit 3296671). Owner chose **history purge**. Executed on a fresh mirror clone: `git filter-repo --path ".claude - Copy - Copy" --invert-paths` plus a `--replace-text` scrub (the token value also appeared in `audit-artifacts/SYSTEM_AUDIT_REPORT_v5.html` and `system-findings-v5.json`); force-pushed as `dc92944` (owner-approved force-push, whole history rewritten). Verified: 0 blobs in any ref carry the token; 0 commits touch the path; manifests unchanged (git-blob hashes, content-addressed). The repo is **PUBLIC** — owner must revoke the token at the DeepSeek console and close PRs #1–#18 / delete their branch refs (see Credential-Rotation.md log).
- **e2e hosted-CI root cause (3rd round, fixed)**: success-path product image fixtures used `localhost`, which passes IMAGE_HOST_ALLOWLIST_RE but fails `@IsUrl` (TLD required); `example.com` fails the allowlist. Verified against the compiled DTO: only the default S3 host (`https://storage.clothmarket.pk/…`) passes both. CI shards all green (148+173+148+154 = 623/623, p5Prod 201) after the fix; the contract battery's `VALUE_OVERRIDES.images` (cdn.clothmarket.test), challenger 5.3, `docs/API-Spec.md` Example B, and the e2e rejection fixtures were moved to the S3 host for the same reason, and a SYS5-WEB-001 negative check (allowlist rejection, 400 + message) was added. Local proof: challenger 83/83, contract 164/0.
- **M0-M3 PostgreSQL gates**: after `composer install --locked` was fixed (no such flag), the first full battery exposed and fixed: (1) Laravel v13.45 has no `Blueprint::check()` — provided as Blueprint/PostgresGrammar macros in AppServiceProvider (the command parameters must not carry a `name` key — createCommand() array_merges it over the command name and silently drops the command; caught by toSql tracing); (2) 000011 self-FK ordering (PostgreSQL validates FKs immediately — unique before FK); (3) missing Laravel `.gitkeep` markers; (4) mockery/mockery missing from require-dev; (5) HealthEndpointTest cache-control directive assertion (Symfony appends ', private'); (6) RequireVerifiedIdentity now 401s anonymous callers; (7) TenantOnboardingApiTest truth assertions elevate via `SET LOCAL ROLE clothhub_test_app` + GUC context, and the anonymous-review call now flushes headers + forgets guards (both persist across calls in one test method).
- Local replica verification: PG16-alpine container + all six provisioning SQL files + `verify_ci_runtime_login.sql` + `route:list` as clothhub_app + full PHPUnit — 36/42 pass. **Remaining: 3 reviewer tests + 14 tenant-seeding tests are blocked by the by-design platform-membership seeding gap** (no in-process INSERT grant on `platform_memberships` for any role; reviewers are admin-seeded) — this is the next gate-reconciliation work item, not a product defect.
