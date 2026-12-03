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
