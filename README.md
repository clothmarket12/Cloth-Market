# ClothMarket

Multi-tenant SaaS marketplace for clothing shops in Pakistan. This repository is the monorepo for the platform.

## Documentation (read first)

| Document | Purpose |
| --- | --- |
| docs/SRS-ClothMarket.md | Authoritative requirements (145 FRs, NFRs, business rules, use cases) |
| docs/MVP-Scope.md | Phase 1 scope, milestones M1–M5, launch metrics |
| docs/Product-Backlog.md | 91 MVP user stories in 17 epics |
| docs/Architecture.md | Stack proposal, tenancy strategy, subsystems, ops |
| docs/API-Spec.md | REST API v1 conventions and catalogue |
| docs/openapi.yaml | Machine-readable OpenAPI 3.0 specification |
| docs/Wireframes.md | Wireframes for the six key screens |

## Repository layout

```
apps/
  api/            NestJS backend (modular monolith)
  web-dashboard/  React shop dashboard   (scaffold: pnpm create vite)
  web-storefront/ Next.js storefront     (scaffold: pnpm create next-app)
  web-admin/      React admin panel      (scaffold: pnpm create vite)
  mobile/         Flutter Android/iOS app (scaffold: flutter create)
packages/
  shared/         Shared TypeScript contracts
docs/
docker-compose.yml   Postgres 16 + Redis 7
```

## Bootstrap

1. Install pnpm 9 and Node 20.
2. `pnpm install`
3. `docker compose up -d` (Postgres + Redis)
4. Copy `.env.example` to `.env` and fill secrets.
5. `pnpm dev:api` — API on http://localhost:3000/api/v1

Web apps: `pnpm create vite apps/web-dashboard --template react-ts` (likewise web-admin), and `pnpm create next-app apps/web-storefront --ts`.
Mobile: `flutter create apps/mobile` (Flutter SDK required).

## Running the stack

| App | Command | URL |
| --- | --- | --- |
| API (NestJS) | `pnpm dev:api` | http://localhost:3000/api/v1 |
| Storefront (Next.js 16) | `pnpm --filter @clothmarket/web-storefront dev` | http://localhost:3001 |
| Admin panel (Vite React) | `pnpm --filter @clothmarket/web-admin dev` | http://localhost:3002 |
| Shop dashboard (Vite React) | `pnpm --filter @clothmarket/web-dashboard dev` | http://localhost:3003 |
| Mobile app (Flutter, Android/iOS) | `cd apps/mobile && flutter run` | emulator/device (SDK: D:\flutter-sdk) · APK: apps/mobile/build/app/outputs/flutter-apk/app-debug.apk |

The storefront consumes the public API (`/s/{slug}`, `/s/{slug}/checkout`, `/track/{number}`); the browser fetches from `NEXT_PUBLIC_API_BASE` (defaults to http://localhost:3000/api/v1).

## Dev mode (current state)

The API runs with in-memory repositories and a console SMS provider — no database required.

- **Start:** `pnpm dev:api` → http://localhost:3000/api/v1 (watch mode).
- **Dev identity headers:** `X-Dev-Tenant-Id` / `X-Dev-User-Id` are honored only when `DEV_AUTH_ENABLED=true` is set in `.env` (and never in production). The e2e suite and the web/mobile apps use them.
- **OTP flow:** `POST /auth/otp/request` returns a `devCode` in development; `POST /auth/otp/verify` issues a JWT whose tenant scope is resolved server-side from `role_assignments` — the request body can no longer supply a tenant.
- **PIN elevation (BR-10/BR-12):** `POST /auth/otp/request` with `purpose=pos_sensitive` then `POST /auth/pin/verify` returns a 5-minute `elevation_token`. POS discounts above `PIN_DISCOUNT_THRESHOLD_PERCENT` (default 20), returns/refunds, invoice voids, and negative-stock overrides all require it via the `X-Elevation-Token` header. In production the phone always comes from the caller's Bearer token; in dev it may be passed in the body. A dev-only static PIN can be configured with `DEV_ELEVATION_PIN`.
- **Errors (RFC 7807):** every error is `application/problem+json` — `{ type, title, status, detail, code, instance }` — with `code`/`message` retained for existing clients.
- **Rate limiting:** fixed-window per client IP (`RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS`, defaults 1000/min); exceeded → 429 + `Retry-After`; `/health` is exempt.
- **Tenant context:** `Authorization: Bearer <token>` (JWT claim), or in development the `X-Dev-Tenant-Id` / `X-Dev-User-Id` header pair (plus an optional `X-Dev-Role: staff` override to exercise RBAC paths). Suspended, pending, or deleted tenants are rejected with 403 before any handler runs.
- **Staff management (FR-AUTH-003/004):** owners manage the team via `GET /staff`, `POST /staff/invite` (issues a `staff_invite` OTP), `PATCH /staff/:userId`, `DELETE /staff/:userId`. RBAC: `staff` can run POS, catalog, customers, orders, and shipping; `owner`-only surfaces (subscriptions, API keys, webhooks, staff mutations) are guarded and return 403 `OWNER_REQUIRED`. Admin billing: `POST /admin/shops/:shopId/subscribe` (admin panel Billing tab).
- **Seeded catalog:** each new tenant gets two demo products (Embroidered Kameez, Cotton Shalwar) on first access.
- **Endpoints so far:** `GET /health`, `POST /auth/otp/request`, `POST /auth/otp/verify`, `GET/POST /products`, `GET /products/:id`, `POST /products/:id/variants/:variantId/stock/adjust`, `GET /barcodes/lookup`.
- **Real persistence:** PostgreSQL 18 local (role `clothmarket` / `clothmarket_dev`, database `clothmarket`). With `DATABASE_URL` in `.env`, the catalog **and order book** (orders, items, invoices, payments, stock ledger, per-tenant sequences) run on TypeORM + row-level security; without it, the in-memory repositories take over. Rebuild the database any time with `pnpm --filter @clothmarket/api migrate` (runs `scripts/migrate.ts`, which applies migrations in order and skips `002`/`013`/`014`/`015`), or manually with `apps/api/migrations/002_dev_setup.sql` → `001_initial_schema.sql` → `003_dev_seed.sql` → `004_grants.sql` → `005_public_lookup.sql` → `006_billing_seed.sql` → `007_shipping.sql` → `008_marketplace.sql` → `009_loyalty.sql` → `010_integrations.sql` → `011_api_key_lookup_fix.sql` → `012_checkout_idempotency.sql` → `013_least_privilege_grants.sql` → `014_marketplace_city.sql` → `015_admin_set_shop_status.sql`. The setup, schema, and seeds run as the postgres superuser; `012` is also safe to run as the app role, and `013`/`014`/`015` must run as the postgres superuser (`013` replaces the blanket grants from `004` with least privilege, `014` pushes the marketplace city filter into SQL, `015` routes admin shop-status changes through a SECURITY DEFINER function). Set `PG_SUPER_URL` in `.env` (see `.env.example`) and run `pnpm --filter @clothmarket/api migrate:super` to apply the superuser batch (`013` least privilege, `014` marketplace city, `015` admin status function, `016` staff grants); CI runs the e2e suite against a fresh Postgres in `.github/workflows/ci.yml`.
- **Stable server:** `pnpm --filter @clothmarket/api build` then `node dist/main.js` from `apps/api` (the nest watcher is flaky in this workspace — production mode is the reliable choice). Catalog, orders, payments, and billing are all TypeORM-backed; POS checkout commits atomically in one transaction (UnitOfWork in apps/api/src/database).

## Architecture in one paragraph

NestJS modular monolith (one module per epic) behind PostgreSQL with row-level
security; tenant isolation is enforced in four layers (JWT claim, middleware
context, repository scoping, RLS). POS checkout runs in a single database
transaction with idempotency keys; external effects flow through an outbox to
BullMQ workers. Money is integer paisa. See docs/Architecture.md for the full
design and the open technical decisions awaiting confirmation.
