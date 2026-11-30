# ClothMarket — Multi-tenant Fashion Retail Platform

ClothMarket is a Pakistani fashion marketplace platform: a multi-tenant POS and
e-commerce backend, an offline-first Flutter mobile POS, a shop-owner dashboard,
a platform admin console, and a customer storefront — all sharing one NestJS API
and one PostgreSQL database with row-level security (fail-closed).

## Components

| App | Port (dev) | Stack | Purpose |
| --- | --- | --- | --- |
| `apps/api` | 3000 | NestJS 10 + TypeORM + PostgreSQL 16 | Multi-tenant API, POS checkout, orders, returns, billing, loyalty, marketplace, webhooks, reports |
| `apps/web-storefront` | 3001 | Next.js 16 (App Router, SSR + ISR) | Customer storefront: SSR shop pages with per-shop metadata + ISR, cart/checkout (COD), order tracking, marketplace search |
| `apps/web-admin` | 3002 | React 19 + Vite | Platform admin: shop approvals, subscriptions, outbox, audit, reports, settings |
| `apps/web-dashboard` | 3003 | React 19 + Vite | Shop dashboard: POS, catalog, orders, returns, security (EN/UR RTL) |
| `apps/mobile` | — | Flutter (Android/iOS) | Mobile POS: barcode scan, cart, PIN elevation, offline sales queue, returns, stock (EN/UR RTL) |
| `packages/shared` | — | TypeScript | Shared DTO contracts, tax math, phone normalization, state machines |
| `tests/e2e` | — | Playwright + Node test | Harness that boots ephemeral DB + all apps; browser tiers |

## Quick start (development)

Prerequisites: Node 24, pnpm 11.7.0, PostgreSQL 16+, Flutter (for mobile).

```bash
# 1. Configure environment (generates your own local DB password into .env)
bash scripts/init-local-db.sh   # or: cp .env.example .env, then edit
bash scripts/install-git-hooks.sh   # pre-commit secret scan

# 2. Install dependencies
pnpm install

# 3. Create the database schema (migrations 001-078)
pnpm --filter @clothmarket/api migrate:super

# 4. Start the API
pnpm --filter @clothmarket/api dev:api   # or: cd apps/api && pnpm start:dev

# 5. Start the web apps (separate terminals)
cd apps/web-storefront && pnpm dev        # :3001
cd apps/web-admin && pnpm dev             # :3002
cd apps/web-dashboard && pnpm dev         # :3003
```

> **Demo data:** migrations seed a demo shop (`demo-shop`). When migrating with
> `NODE_ENV=production`, `migrate.ts` automatically suspends the demo tenant so
> no demo data is live-exposed (it cannot be skipped — later migrations
> reference its IDs).

> **Env templates:** `.env.example` is the development template
> (`NODE_ENV=development`, `SMS_REQUIRED=false`, `TRUST_PROXY=false`) — the
> `cp .env.example .env` step above yields a bootable dev environment with no
> production boot refusals. `.env.production.example` carries the production
> defaults and fail-closed warnings. The two files have identical key sets and
> `pnpm --filter @clothmarket/api check:env` gates drift in CI.

## Verification matrix

| Suite | Command | Result (Phase 6) |
| --- | --- | --- |
| API unit | `pnpm --filter @clothmarket/api test` | 175/175 suites |
| API e2e | `pnpm --filter @clothmarket/api test:e2e` | 486 checks, 4 parallel CI shards (e2e job; needs migrated dev DB) |
| Challenger | `pnpm --filter @clothmarket/api test:challenger` | 83/83 |
| Financial | `pnpm --filter @clothmarket/api test:financial` | 16/16 |
| Contract | `pnpm --filter @clothmarket/api test:contract` | 164/164 |
| OpenAPI coverage | `pnpm --filter @clothmarket/api test:openapi` | 202/202 |
| Production-auth path | `pnpm --filter @clothmarket/api test:prod-auth` | CI (e2e job; needs migrated DB) |
| Harness | `pnpm --filter @clothmarket/e2e test:harness` | 18/18 |
| Browser E2E | `pnpm --filter @clothmarket/e2e test` | tiers 1-4: API smoke, dashboard, admin, storefront |
| Storefront unit | `pnpm --filter @clothmarket/web-storefront test` | 49/49 |
| Storefront prerender | `pnpm --filter @clothmarket/web-storefront test:prerender` | /[locale]/s/* static/ISR asserted |
| Dashboard unit | `pnpm --filter @clothmarket/web-dashboard test` | 144/144 |
| Admin unit | `pnpm --filter @clothmarket/web-admin test` | 34/34 |
| Flutter | `cd apps/mobile && flutter test` | 90/90 |
| Flutter analyze | `cd apps/mobile && flutter analyze` | clean |
| Env-doc drift | `pnpm --filter @clothmarket/api check:env` | green (89 documented keys) |
| Dependency usage | `pnpm deps:check` | green (all workspace packages) |

CI (`.github/workflows/ci.yml`) runs build + e2e + browser-e2e + mobile jobs on
push/PR; `security.yml` adds dependency audit + full-history secret scanning,
`codeql.yml` static analysis, and `workflow-lint.yml` actionlint/zizmor on
every workflow. A weekly `restore-drill.yml` proves the backup/restore path.
`tests/e2e` is a pnpm workspace package (run it with
`pnpm --filter @clothmarket/e2e ...`).

## Documentation

- `docs/SRS-ClothMarket.md`, `docs/MVP-Scope.md`, `docs/API-Spec.md`,
  `docs/Database-Schema.md`, `docs/Product-Backlog.md`, `docs/Wireframes.md`
- `docs/Architecture.md` — target architecture (implementation status marked)
- `docs/Deployment-Runbook.md` — how to deploy what exists today; release,
  backup/restore and rollback procedures
- `docs/Credential-Rotation.md` — local DB/app secret rotation + leak response
- `docs/Release-Notes.md` — release status, payment gateway stance, deferred work

## Payment gateway status

See `docs/Release-Notes.md`. In short: **cash and COD only**; `card`,
`jazzcash`, and `easypaisa` are reserved in the DB enum and rejected by every
API until a client implements checkout for them — no live gateway is wired
(SRS open question #2).
