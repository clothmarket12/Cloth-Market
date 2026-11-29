# ClothMarket

ClothMarket is a multi-tenant fashion retail platform for Pakistan: a POS and
e-commerce backend, an offline-first Flutter mobile POS, a shop-owner
dashboard, a platform admin console, and a customer storefront — all sharing
one NestJS API and one PostgreSQL database with row-level security
(fail-closed). Money is integer paisa end-to-end, checkouts are single
transactions with idempotency, and tenant isolation is enforced in four layers
and proven by automated cross-tenant tests in CI.

## Components

| App | Port (dev) | Stack | Purpose |
| --- | --- | --- | --- |
| `apps/api` | 3000 | NestJS 10 + TypeORM + PostgreSQL 16 | Multi-tenant API, POS checkout, orders, returns, billing, loyalty, marketplace, webhooks, reports |
| `apps/web-storefront` | 3001 | Next.js 16 (App Router, SSR + ISR) | Customer storefront: SSR shop pages with per-shop metadata + ISR, cart/checkout (COD), order tracking, marketplace search |
| `apps/web-admin` | 3002 | React 19 + Vite | Platform admin: shop approvals, subscriptions, outbox, audit, reports, settings |
| `apps/web-dashboard` | 3003 | React 19 + Vite | Shop dashboard: POS, catalog, orders, returns, security (EN/UR RTL) |
| `apps/mobile` | — | Flutter (Android/iOS) | Mobile POS: barcode scan, cart, PIN elevation, offline sales queue, returns, stock (EN/UR RTL) |
| `packages/shared` | — | TypeScript | Shared DTO contracts, tax math, phone normalization, state machines |
| `tests/e2e` | — | Playwright + Node test | Harness that boots ephemeral DB + all apps; browser tiers 1–4 |

## Quick start

See [docs/README.md](docs/README.md) — one command initializes a local
Postgres password (`.env`), then `pnpm install`, `migrate:super` and per-app
`pnpm dev` bring the whole platform up. The development env template
(`.env.example`) boots out of the box; `.env.production.example` carries the
production defaults and fail-closed boot warnings. Both templates are kept in
sync with the code by `pnpm --filter @clothmarket/api check:env` (drift gate).

## Verification gates

CI (`.github/workflows/ci.yml`) runs on push/PR: `pnpm -r build`, storefront
prerender, `pnpm -r lint` (tsc/oxlint across all apps), API script
typechecking, the unit/financial/contract/openapi/challenger/prod-auth suites,
the sharded API e2e suite, Playwright browser tiers 1–4 with failure
artifacts, the production-mode storefront smoke (ISR cycle), Flutter analyze
and test, the env-doc drift gate (`check:env`) and the dependency-usage gate
(`deps:check`). `security.yml` adds dependency audit + full-history secret
scanning, `codeql.yml` static analysis, `workflow-lint.yml` actionlint/zizmor,
and a weekly `restore-drill.yml` proves the backup/restore path. Exact suite
commands and current results are in [TEST_READY.md](TEST_READY.md).

## Documentation

- `docs/SRS-ClothMarket.md`, `docs/MVP-Scope.md`, `docs/API-Spec.md`,
  `docs/Database-Schema.md`, `docs/Product-Backlog.md`, `docs/Wireframes.md`
- `docs/Architecture.md` — target architecture (implementation status marked)
- `docs/Deployment-Runbook.md` — deploy, release, backup/restore and rollback
- `docs/Credential-Rotation.md` — local DB/app secret rotation + leak response
- `docs/Release-Notes.md` — release status, payment gateway stance, deferred work
- `PROJECT.md` — feature inventory and milestone status

## Naming & terminology

Canonical names used across code, docs and reviews:

| Canonical name | Path |
| --- | --- |
| API | `apps/api` |
| Storefront | `apps/web-storefront` |
| Admin console | `apps/web-admin` |
| Shop dashboard | `apps/web-dashboard` |
| Mobile POS | `apps/mobile` |
| shared | `packages/shared` |

Remediation work is numbered by **Phase** (0–6), not "cycle". "Admin panel" is
"Admin console"; the dashboard is the "Shop dashboard"; the Flutter app is the
"Mobile POS".

## Appendix: Copilot agent package

This repository also carries a GitHub Copilot multi-agent team pack
(`.github/agents/`, `.github/skills/ai-software-company`). The files
`PACKAGE_MANIFEST.json`, `SHA256SUMS.txt` and `RELEASE_NOTES_v1.4.0.json`
document that installed package — do not delete them (the skills reference
them). Everything above this appendix describes the ClothMarket application,
which is what the agents build and maintain.
