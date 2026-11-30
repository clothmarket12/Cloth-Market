# ClothMarket — Release Notes v1.0 (cycle 5, QA/release-readiness)

## Release stance

- **Cash & COD only.** No live payment gateway is wired. The POS and storefront
  request contracts accept only `cash` / `cod` (cs-11); `card`, `jazzcash`,
  `easypaisa` and DB `split` are reserved in the DB enum until a client
  implements them (provider contract is SRS open question #2, FR-PAY-001).
- **OTP SMS goes through the HTTP gateway adapter** (`SMS_GATEWAY_URL`, aliases
  `SMS_API_URL`/`SMS_WEBHOOK_URL`, optional `SMS_API_KEY` bearer). Development
  and test fall back to console logging; production refuses to boot without a
  gateway (`SMS_REQUIRED=false` opts out) and OTP requests fail with 502
  `SMS_SEND_FAILED` when delivery fails instead of silently dropping codes.
- Demo seed data is structural to the migration set; in production mode the
  migration runner suspends the demo tenant so it is never live-exposed.
- Storefront home is server-rendered (cms-008, fetch-level revalidate 300) and
  shop/product pages are SSR+ISR (revalidate 60s); checkout is a server shell
  with client interactivity.

## Phase 2 remediations

- **adm-08 — scheduled dunning + console wiring.** The overdue-subscription
  lifecycle pass now runs on a schedule (`DUNNING_SCHEDULER_ENABLED=true`,
  default 24h interval, on-boot catch-up) with per-run audit rows (actor
  `system`, action `admin.billing.dunning_run`, `scheduled: true`) and stderr
  alerting on failure. The admin console Billing tab gained "Run dunning
  pass" with a result summary, plus per-shop Cycle/Status columns and a
  "Cancel subscription (reason)" action backed by the existing admin cancel
  endpoint.

## Phase 3/4 remediations

- **PERF-016 — inbox sort index + notification retention.** `notifications_tenant_sort_idx` on `(tenant_id, (COALESCE(sent_at, created_at)) DESC)` (migration 055, built CONCURRENTLY) removes the per-page full sort of the tenant's notification set; a retention pass (`NOTIFICATIONS_RETENTION_ENABLED=true`, default 24h interval, on-boot catch-up) prunes read notifications after 90 days and everything after 365 days via the `prune_notifications()` SECURITY DEFINER function, with per-run audit rows (actor `system`, action `notifications.retention_run`).

## Verification performed in this cycle

Current baselines at HEAD (the five-cycle audit program + system audit):

| Check | Result |
| --- | --- |
| API unit (ts-node runner) | 315 suites |
| API e2e (4 shards, strict validation gate) | 616 checks, 0 failed |
| Contract / openapi | 164 / 206 |
| Financial / challenger / prod-auth | 16 / 83 / 35 |
| Concurrency / repo-parity | 6 / 14 |
| Coverage ratchet | 16 modules, all floors green |
| Browser tiers (Playwright tier1-4) | 26 tests |
| web-dashboard unit (vitest) + build | 180 + build |
| web-admin unit (vitest) + build | 57 + build |
| storefront vitest + build + prerender | 100 + 600 pages |
| Flutter analyze / tests | clean / 118 |
| Harness checks | 18/18 |
| Budgets / env-drift / deps | 23 paths / 92 keys / pass |

## Fixes landed in this cycle (QA & release readiness)

- Phase 2 item 2.2 (dash-08): plan-upgrade payment capture with pending_payment
  verification flow (migration 048), dashboard payment-reference step with
  actionable error copy, and cancel/downgrade actions with confirmation.

### Phase 2 (audit remediation)

- APIDB-014 webhook contract v1: payload carries `tenant_slug` (plus additive
  `tenant_id`/`v`), `X-CM-Signature` is `t=<unix-seconds>,v1=<HMAC over t.body>`
  with a 300s replay window, and an endpoint auto-disabled after 20 consecutive
  failures now alerts the owner (in-app `webhook_disabled`) and writes a
  `webhook.disable` audit row.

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

## Resolved in the optional-increments pass (after cycle 5)

- Webhook **DNS pinning**: resolved IPs are pinned at registration and
  re-verified at delivery (drift or non-resolution fails the delivery).
- **Per-order tracking tokens** (`tracking_token`, migration 035): checkout
  returns a 32-char hex token and the storefront track page supports
  `/track?t=<token>`; legacy number+phone tracking still works.
- Admin console **native `confirm`/`prompt` replaced** with themed in-app
  modals (block user, report resolution, suspend reason, support session,
  plan subscription flows).
- Playwright **tier1 API smoke** spec added (health, admin login, shop +
  catalog provisioning through public endpoints).
- **Storefront per-shop SSR + metadata**: `/s/[slug]` is now a server
  component — the first paint contains the shop's name, description, and
  catalog (ISR revalidate 60s), with per-shop `<title>`/OG tags for SEO and
  social sharing. Search, filters, cart and checkout hydrate on top. Verified
  by a no-JavaScript Playwright test (tier4) and a raw-HTML check.

## Repository state

- Branch: master (pushed). The five-cycle audit program commits span
  `1285dd9`..`d76dc28`; the system-audit report and its remediation follow.
  Authoritative history: `git log` on master.
- Live tunnel URLs (dev demo): API-only tunnel for the mobile app. Not a
  production deploy.
