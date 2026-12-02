# Project: ClothMarket Full-Platform Remediation

## Architecture
- **apps/api**: NestJS multi-tenant e-commerce & POS backend, PostgreSQL persistence via TypeORM, raw SQL migrations, JWT + static PIN authentication, webhook integrations, multi-replica rate limiting, atomic OTP cooldowns.
- **apps/mobile**: Flutter offline-first mobile POS & shop management application with local sales queue, camera barcode scanner, Return Requests management, and Inventory Stock Adjustments.
- **apps/web-dashboard**: React/Vite web dashboard for store owners and managers (POS, catalog, orders, returns, settings, security).
- **apps/web-admin**: React/Vite superadmin platform management console (tenants, approvals, outbox, plans).
- **apps/web-storefront**: Next.js 16 (App Router, SSR+ISR) server-rendered storefront with tax-inclusive checkout and customer returns portal.
- **packages/shared**: Shared business logic, transition state machines, phone normalization, and DTO contracts.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Dev Auth Guard | Block X-Dev-* headers & dev OTP unless dev env & DEV_AUTH_ENABLED=true | M0 | F-01, F-02, F-85 |
| 2 | Strong JWT Secret | Reject startup if JWT_SECRET < 32 chars in non-dev env | M0 | F-20, F-22 |
| 3 | Bearer Token & Refresh | Issue standard Bearer JWTs with user UUID sub, rotate refresh tokens in PostgreSQL | M0 | F-05, F-36 |
| 4 | Safe Migrations & Ledger | schema_migrations tracking, non-destructive 019_outbox.sql | M0 | F-13, F-14 |
| 5 | Webhook SSRF Hardening | Block loopback/private/bogon IPs, re-resolve DNS at delivery, manual redirect | M0 | F-07, F-35 |
| 6 | Storefront Tax Parity | Calculate tax identically (17% std, 0% textile/zero) across POS & Storefront | M1 | F-03 |
| 7 | Mobile Offline Retention | Preserve failed offline sales in local storage with error details; resolution UI | M1 | F-04, F-44 |
| 8 | Staff Elevation & PIN | Static 4-6 digit hashed Manager PIN, single-use elevation tokens | M1 | F-17, F-18, F-19 |
| 9 | State Persistence | Postgres tables for POS carts, OTP, rate limits; remove Redis/BullMQ | M1 | F-36, F-77 |
| 10 | POS Returns & Voids | Prorated return discounts, CHECK (returned_qty <= qty), atomic invoice void | M1 | F-09, F-12, F-24 |
| 11 | Catalog & Category CRUD | Full category lifecycle, product/variant CRUD, barcode lookup | M2 | F-11, F-16, F-49 |
| 12 | Merchant Onboarding & Settings | Shop registration and settings endpoints & dashboard views | M2 | F-56, F-57 |
| 13 | Mobile & Web Manifests | Camera usage permissions in iOS/Android manifests, debug-only cleartext | M2 | F-15, F-31 |
| 14 | Cross-Platform Testing | Passing unit, E2E, Flutter analyze/test, and lint suites (suite counts in TEST_READY.md) | M3 | R1-R5 |
| 15 | Multi-Replica Rate Limiting & Eviction | Tiered rate limiting with route keys and automatic table eviction | M4 | PR4-01, P5-B02 |
| 16 | Distributed OTP Cooldown & Atomic Locks | 60-second OTP cooldown and atomic attempt counter across replicas | M4 | PR4-01, P5-B03, P5-B04 |
| 17 | Database Migration 025 Outbox Defect Fix | Correct outbox_retry RPC removing non-existent locked_at/locked_by columns | M4 | P5-DB01 |
| 18 | Auth Tenant Elevation Isolation | Remove inMemoryPins tenant bypass in AuthService.isManagerOrOwner | M4 | P5-B01 |
| 19 | External Gateway Resilience & Media Validation | Gateway timeout (5s) boundaries, error classification, catalog media URLs & presigned endpoints | M4 | PR4-02, PR4-03, P5-B05, P5-B06 |
| 20 | Mobile Return Requests & Stock Adjustments Parity | Full mobile UI & services for Returns, Stock adjustments, and 5-tab shell | M5 | R2 |
| 21 | Mobile Offline Dead-Letter Conflict Resolution | Resolution UI for 409 STOCK_INSUFFICIENT (reconcile, modify, discard) | M5 | PR4-04 |
| 22 | Pass-5 Automated Regression Hardening | Section 29 in e2e.ts, new challenger assertions, mobile widget tests | M6 | R4 |
| 23 | Final Platform Verification & Forensic Audit | All build/lint/test gates passing 100%, zero integrity violations | M7 | R1-R4, AC |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M0 | Security & Core Migrations | Auth hardening, JWT, safe migrations, SSRF defense | none | DONE |
| M1 | Financial Integrity & POS Ops | Tax parity, offline queue, staff PIN, returns, persistence | M0 | DONE |
| M2 | Admin, Catalog & Client Apps | Category CRUD, onboarding, shop settings, mobile manifests | M1 | DONE |
| M3 | Comprehensive Verification & Audit | Automated tests (unit, e2e, flutter, lint) & forensic audit | M0, M1, M2 | DONE |
| M4 | Backend Hardening, DB Migrations & Multi-Replica Readiness | Outbox RPC fix (025), tenant auth leak fix, rate limit tiering & eviction, OTP cooldown & atomic attempts, gateway boundaries & media validation | none | DONE |
| M5 | Mobile Feature Parity & Offline Dead-Letter Resolution | ReturnsScreen, StockScreen, ManagerPinDialog, DeadLetterResolutionDialog, 5-tab HomeShell, ApiClient MockClient support | M4 | DONE |
| M6 | Test Suite Coverage & Regression Hardening | Challenger assertions, Section 29 in e2e.ts, Flutter widget tests | M4, M5 | DONE |
| M7 | Final Platform Verification & Forensic Integrity Audit | Production builds, linting, 100% test execution, forensic audit gate | M4, M5, M6 | DONE |

## Interface Contracts
### `POST /auth/pin/verify`
- Request: `{ tenant_id: string, phone: string, pin: string, purpose: string }`
- Response: `{ elevation_token: string, expires_in: number }`

### `POST /catalog/media/presigned-url`
- Request: `{ filename: string, content_type: string }`
- Response: `{ upload_url: string, public_url: string, key: string, headers: Record<string, string> }`

### `POST /variants/:id/stock-adjustments` & `POST /products/:productId/variants/:variantId/stock/adjust`
- Request: `{ delta: number, reason: string, note?: string, allow_negative?: boolean }`
- Headers: `X-Elevation-Token` (required if `variant.stock + delta < 0`)
- Response: `{ success: boolean, new_stock: number, previous_stock: number }`

### `GET /returns` & `POST /returns/:id/approve` & `POST /returns/:id/reject`
- Approve Request: `{ restock: boolean, resolution: 'refund' | 'replace', note?: string }`
- Reject Request: `{ note: string }`
- Headers: `X-Elevation-Token` (required if role is staff)

## Code Layout
- `apps/api/src/modules/auth/`: Authentication, OTP, PIN, elevation tokens.
- `apps/api/src/common/http/`: RateLimitMiddleware, HTTP utilities.
- `apps/api/src/common/tenant/`: Tenant middleware, owner guard.
- `apps/api/src/modules/integrations/`: Webhook delivery, SMS/Courier gateways, SSRF validation.
- `apps/api/src/modules/pos/`: POS orders, returns, cart management.
- `apps/api/src/modules/catalog/`: Products, variants, categories, media upload.
- `apps/api/src/modules/returns/`: Return requests management.
- `apps/api/src/modules/shipping/`: Shipping providers, pickup codes, tracking.
- `apps/api/migrations/`: SQL migration files (all migrations in `apps/api/migrations`; the authoritative ledger is the schema_migrations table).
- `apps/mobile/lib/`: Flutter screens, offline queue, models, widgets, services.
- `apps/mobile/test/`: Flutter widget & unit tests.
- `apps/web-dashboard/src/`: Merchant dashboard screens and components.
- `apps/web-admin/src/`: Superadmin portal screens.
- `apps/web-storefront/app/`: Next.js storefront pages and checkout.
