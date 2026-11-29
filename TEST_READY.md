# Test Suite Overview (regenerated cycle 5)

All commands use pnpm (the repo is pnpm-only, `packageManager` is pinned to
`pnpm@11.7.0`). Counts below are from the most recent verified local run
(cycle 5).

## Suites

| Suite | Command | Result |
| --- | --- | --- |
| API unit | `pnpm --filter @clothmarket/api test` | 37/37 suites |
| API e2e (dev-auth, 41 sections) | `pnpm --filter @clothmarket/api test:e2e` | 290 / 0 failed |
| Security challenger | `pnpm --filter @clothmarket/api test:challenger` | 59/59 |
| Financial challenger | `pnpm --filter @clothmarket/api test:financial` | 14/14 |
| Production-auth path | `pnpm --filter @clothmarket/api test:prod-auth` | 10/10 |
| Browser harness checks | `pnpm --filter @clothmarket/e2e test:harness` | 18/18 |
| Playwright browser tiers | `pnpm --filter @clothmarket/e2e test` | tier1 API smoke; tier2 dashboard (OTP sign-in, POS sale, PIN return); tier3 admin (OTP+TOTP sign-in, shop lifecycle, outbox/ops); tier4 storefront checkout & no-JS SSR |
| web-dashboard unit | `pnpm --filter @clothmarket/web-dashboard test` | 3/3 |
| web-admin unit | `pnpm --filter @clothmarket/web-admin test` | 2/2 |
| Flutter tests | `cd apps/mobile && flutter test` | 31/31 |
| Flutter analyze | `cd apps/mobile && flutter analyze` | no issues |

## Notes

- `test:e2e` requires a live API on `http://localhost:3000/api/v1`
  (`cd apps/api && pnpm start:dev`) and a dev database. It is intended for a
  **dedicated dev DB** — set `E2E_CLEAN_OTP=1` only when you own the DB.
- `test:e2e` sections are order-dependent; investigate the FIRST failure.
- `tests/e2e` is a pnpm workspace package (`@clothmarket/e2e`): the root
  `pnpm install` covers it and the root security overrides/lockfile govern its
  graph. Install Chromium once with
  `pnpm --filter @clothmarket/e2e exec playwright install chromium`.
- The root `pnpm test` excludes `@clothmarket/e2e` (it would launch Playwright
  without browsers/servers); use `pnpm test:browser` for the browser tiers.
- The browser suite boots ephemeral Postgres + API + all three web apps via
  `global-setup.ts` — API `dist/main.js` must exist (`pnpm -r build` first).
- CI mirrors all of the above in `.github/workflows/ci.yml`.
