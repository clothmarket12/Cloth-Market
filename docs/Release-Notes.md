# ClothMarket — Release Notes v1.0 (cycle 5, QA/release-readiness)

## Release stance

- **Cash & COD only.** No live payment gateway is wired. POS `method: card |
  jazzcash | easypaisa` are treated as *recorded* payments (adapter seam ready;
  provider contract is SRS open question #2).
- **OTP SMS delivery is a console-only adapter seam.** The `ConsoleSmsProvider`
  logs codes in development; a real SMS provider must be wired before going
  live with production OTP login.
- Demo seed data is structural to the migration set; in production mode the
  migration runner suspends the demo tenant so it is never live-exposed.
- Storefront renders client-side (per-shop SSR/ISR is deferred).
- Webhooks accept any host at creation time (DNS pinning deferred, cycle 1).

## Verification performed in this cycle

| Check | Result |
| --- | --- |
| API e2e (dev-auth, 41 sections) | 285 passed / 0 failed |
| API unit | 37/37 suites |
| Security challenger | 58/58 |
| Financial challenger | 14/14 |
| Production-auth path (no dev headers) | 10/10 |
| Playwright browser tier4 (storefront browse → add → COD checkout) | 1/1 |
| Harness checks | 18/18 |
| web-dashboard unit (vitest) | 3/3 |
| web-admin unit (vitest) | 1/1 |
| Flutter tests | 31/31 |
| Flutter analyze | clean |
| API `tsc --noEmit` / `nest build` | clean |
| Dashboard/admin oxlint + tsc + vite build; storefront lint + build | clean |

## Fixes landed in this cycle (QA & release readiness)

- CI: browser-e2e job is a real gate (Playwright tier4 spec + harness checks),
  Flutter job pins a version, health wait fails the job, pnpm pinned to 11.7.0.
- New production-auth path test (`apps/api/scripts/prod-auth.e2e.ts`).
- Frontend unit tests added for web-dashboard (PlanPill, NotificationBell) and
  web-admin (App shell) via Vitest + Testing Library.
- Mobile POS widget tests (search → add → charge success; 409 conflict surface).
- e2e webhook assertion polls up to 15s (no fixed sleep).
- Unit runner isolates failures (all checks run, failures enumerated).
- e2e OTP cleanup is opt-in (`E2E_CLEAN_OTP=1`) to protect shared dev DBs.
- Demo seed: suspended in production by `migrate.ts`.
- Docs: `docs/README.md` (product), `docs/Deployment-Runbook.md`,
  `docs/Architecture.md` status notes, `TEST_READY.md` regenerated,
  `.env.example` completed (SMS aliases included).

## Deferred / owner decisions

1. **Payment gateway provider contract** — SRS open question #2 (needs owner
   decision on JazzCash/Easypaisa/cards provider before a live gateway).
2. **Infrastructure provisioning** — Dockerfiles, k8s/Terraform, managed HA
   Postgres, backups/WAL are planned but not provisioned; ownership needed.
3. **Real SMS provider** for OTP login in production.
4. **Storefront SSR** for per-shop pages (SEO/LCP), currently client-rendered.
5. **Webhook DNS pinning** and **per-order tracking tokens** (cycle 1 deferrals).
6. **Admin UI** still uses native `confirm`/`prompt` in a few flows (cycle 3).

## Repository state

- Branch: working tree (local). Latest commits include the 5-cycle remediation
  series (`b05d909`…`d981861`). Cycle-5 commit: `d981861`.
- Live tunnel URLs (dev demo): see session handover. Not a production deploy.
