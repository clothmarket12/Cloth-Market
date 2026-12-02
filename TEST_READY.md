# Test Suite Overview (single source of truth for suite counts)

All commands use pnpm (the repo is pnpm-only, `packageManager` is pinned to
`pnpm@11.7.0`). Counts below are the HEAD baselines; this file is the canonical
source other docs point at instead of hardcoding counts.

## Suites

| Suite | Command | Result |
| --- | --- | --- |
| API unit | `pnpm --filter @clothmarket/api test` | 350/350 suites |
| API e2e (dev-auth) | `pnpm --filter @clothmarket/api test:e2e` | 616 checks, 4 CI shards (147/173/148/148) |
| API contract | `pnpm --filter @clothmarket/api test:contract` | 164/164 |
| API openapi coverage | `pnpm --filter @clothmarket/api test:openapi` | 253/253 |
| Security challenger | `pnpm --filter @clothmarket/api test:challenger` | 83/83 |
| Financial challenger | `pnpm --filter @clothmarket/api test:financial` | 16/16 |
| Production-auth path | `pnpm --filter @clothmarket/api test:prod-auth` | 37/37 (needs migrated DB) |
| Concurrency | `pnpm --filter @clothmarket/api test:concurrency` | 8/8 |
| Repo-parity (TypeORM) | `pnpm --filter @clothmarket/api test:repo-parity:typeorm` | 26/26 |
| Browser harness checks | `pnpm --filter @clothmarket/e2e test:harness` | 18/18 |
| Playwright browser tiers | `pnpm --filter @clothmarket/e2e test` | tier1 API smoke; tier2 dashboard (OTP sign-in, POS sale, PIN return); tier3 admin (OTP+TOTP sign-in, shop lifecycle, outbox/ops); tier4 storefront checkout & no-JS SSR |
| web-storefront unit | `pnpm --filter @clothmarket/web-storefront test` | 159/159 |
| web-storefront prerender | `pnpm --filter @clothmarket/web-storefront test:prerender` | /[locale]/s/* static/ISR asserted (cms-004) |
| web-dashboard unit | `pnpm --filter @clothmarket/web-dashboard test` | 199/199 |
| web-admin unit | `pnpm --filter @clothmarket/web-admin test` | 76/76 |
| Flutter tests | `cd apps/mobile && flutter test` | 157/157 |
| Flutter analyze | `cd apps/mobile && flutter analyze` | no issues |
| File budgets | `node scripts/check-file-budgets.mjs` | green — 23 budgeted paths within limits |
| Env-doc drift gate | `pnpm --filter @clothmarket/api check:env` | green — 102 documented keys, templates and code in sync |
| Dependency-usage gate | `pnpm deps:check` | green — no orphan or missing deps in any workspace package |

## Notes

- `test:e2e` requires a live API on `http://localhost:3000/api/v1`
  (`cd apps/api && pnpm start:dev`) and a dev database. It is intended for a
  **dedicated dev DB** — set `E2E_CLEAN_OTP=1` only when you own the DB.
- `test:e2e` sections are order-dependent; investigate the FIRST failure.
  CI runs it as 4 parallel shards (E2E_SHARD/E2E_SHARD_COUNT/E2E_TENANT_NS).
- `tests/e2e` is a pnpm workspace package (`@clothmarket/e2e`): the root
  `pnpm install` covers it and the root security overrides/lockfile govern its
  graph. Install Chromium once with
  `pnpm --filter @clothmarket/e2e exec playwright install chromium`.
- The root `pnpm test` excludes `@clothmarket/e2e` (it would launch Playwright
  without browsers/servers); use `pnpm test:browser` for the browser tiers.
- The browser suite boots ephemeral Postgres + API + all three web apps via
  `global-setup.ts` — API `dist/main.js` must exist (`pnpm -r build` first).
- Every variable the e2e/test harness reads (E2E_*, PROD_AUTH_*,
  PLAYWRIGHT_*_PATH, MIGRATE_LOCK_*, FORBID_NON_WHITELISTED, FINANCIAL_SELF_CHECK)
  is documented in the "Test harness" block of `.env.example` /
  `.env.production.example`; the drift gate keeps that list honest.
- CI mirrors all of the above in `.github/workflows/ci.yml`, plus
  `check:env`, `deps:check`, the production-mode storefront smoke, and the
  `security.yml`/`codeql.yml`/`workflow-lint.yml`/`restore-drill.yml` jobs.
