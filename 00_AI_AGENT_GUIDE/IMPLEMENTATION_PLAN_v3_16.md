# ClothHub Implementation Plan and Build Gates — v3.16

## Mandatory sequence

| Milestone | Outcome | Current source status | Exit gate |
|---|---|---|---|
| M0 | Security, database, offline and adversarial foundations | Remediation source, schema/policy overlays and isolated tests present | Composer lock/install; PostgreSQL 16 migrations, restricted-role RLS/grants, negative SQL, semantic/accounting overlays, offline contract and PHPUnit CI all pass |
| M1 | Laravel API foundation | API v1 operational endpoints, middleware, errors, rate limits, OpenAPI and tests in source | Laravel boot, route:list, health/readiness/meta, auth/middleware behavior and full PHPUnit pass with locked dependencies |
| M2 | Identity, tenant onboarding and PK country context | Partial source slice with registration/email verification, UUID tokens, tenant applications, review/resubmission and country guards | PostgreSQL migrations/RLS/triggers; tenant lifecycle negative SQL; identity/onboarding/RBAC/context/job tests pass under non-owner/non-superuser/NOBYPASSRLS role |
| M3 | Product catalogue and variant management | Source slice exists in v3.13: taxonomy, attributes, product/variant CRUD, matrix, size chart, localization, barcode, price books/resolution and publication/private actions | Migration 011/rollback, all catalogue tables under RLS/grants, PostgreSQL negative constraints, PHPUnit/API/OpenAPI tests, media provider/security validation pass; public exposure remains gated until public read/search/CDN paths exist |
| M4 | Inventory ledger and warehouse | Specification/reference model; implementation not started; blocked until M0-M3 runtime gates are green | Append-only movement ledger, atomic per-location balances, WAC costs, reservations, receiving, transfers, stock counts, adjustment approvals and concurrency tests |
| M5 | Device lifecycle and offline quotas | Offline schemas/protocol and Ed25519 batch-verification primitive exist | Device enrollment, key rotation/revocation, signed quota leases, expiry/recovery and server authorization pass; verifier alone is not a sync service |
| M6 | POS and synchronization | Offline local schemas, API contract and verifier only | Merchant POS checkout, tenders, receipts, shifts/cash drawer, durable outbox, replay/idempotency, sync ingestion/conflicts and Flutter/Tauri/Web POS clients pass end-to-end tests |
| M7 | Procurement and suppliers | Specification only | Supplier onboarding, quotes, POs, receiving, supplier invoices, returns and reconciliation |
| M8 | CRM and loyalty | Specification only | Customer profile/consent, segmentation, loyalty rules, points ledger, campaigns and privacy lifecycle |
| M9 | Orders, storefronts and marketplace | Specification only | Customer checkout, tenant stores, central marketplace, parent/seller orders, inventory reservation, returns, moderation and seller governance |
| M10 | Payments, shipping and integrations | Architecture/adapters planned; providers unselected | Connected seller accounts, own-store gateways, webhooks, idempotency, refunds, shipments, tracking, COD/RTO and reconciliation validated per country |
| M11 | Accounting, tax and workforce | Accounting reference schema/posting guard primitives only | Full double-entry AP/AR/GL, posting sources, periods, reversals, bank reconciliation, reports, country tax and HR/workforce workflows pass |
| M12 | SaaS subscriptions and platform administration | Specifications only | Plans, modules, entitlements, usage metering, AI limits/overage, billing, invoices, custom enterprise contracts and admin tooling pass |
| M13 | AI Voice | Architecture/specification only | Local/regional ASR/LLM/TTS, voice agent tools, permission/confirmation gate, privacy, billing and device/language benchmarks pass |
| M14 | Production certification and country launch | Not started | Security review, performance, DR/restore, monitoring, support/ops, data residency/legal/provider approvals and country release checks pass |

## M0 exit checklist

1. Confirm PHP 8.4, Composer 2 and PostgreSQL 16 in disposable CI.
2. Resolve dependencies, review and commit `composer.lock` once. CI must use `composer install`; never `composer update` in CI.
3. Run all local static/offline validators and PHP lint.
4. Apply Laravel migrations 001–011 as appropriate on disposable databases using the separate DDL connection `pgsql_migrations`.
5. Apply starter RLS and explicit least-privilege grants. Prove runtime/test roles are non-owner, non-superuser and `NOBYPASSRLS`.
6. Execute M2 and M3 negative SQL with `ON_ERROR_STOP=1`.
7. On a separate full-reference database, apply reference schema then overlays 004, 005, 006, 007 in order; run semantic and accounting negative SQL.
8. Prove transaction-local context cannot leak across success, exceptions, nested savepoints, connection reuse or queue worker reuse.
9. Attach exact commit, runtime versions, CI URL, test counts and logs. Do not close M0 from source inspection alone.

## M1 exit checklist

- Composer install from lockfile; Laravel package discovery/bootstrap succeeds.
- `php artisan route:list --path=api/v1` registers documented routes.
- Liveness `/health` has no DB/cache/session dependency; readiness `/ready` reports dependency state; `/meta` exposes safe build metadata.
- Request IDs, version headers, no-store, JSON errors, authentication and throttling tests pass.
- OpenAPI-to-route parity and all PHPUnit tests pass.

## M2 exit checklist

- Email verification, token issue/revoke, password reset and auth throttling pass.
- Tenant creation atomically creates tenant, membership, legal entity, branch, stock location, read-only branch access, accepted terms and immutable submission with idempotency.
- Out-of-band active/effective platform reviewer can approve/request changes/reject; cannot rewrite profile snapshots.
- Resubmission is permitted only after latest `request_changes`, creates a new immutable submission and is idempotent; rejection cannot be reopened.
- PK-only request/action/job guard works; all four custom transaction-local settings are cleaned/reset safely.
- All negative SQL and API tests pass using restricted role.

## M3 exit checklist

- M0/M1/M2 gates already green.
- Migration 011 and rollback/reapply succeed on PostgreSQL 16; all 13 M3 tenant tables are covered by RLS and runtime grants.
- Slug uniqueness, category cycle, primary image, uploaded-video duration/dimensions, active barcode, one primary barcode and price-window overlap negative SQL pass.
- Catalogue CRUD, variant matrix idempotency/concurrency, barcode, effective-dated pricing and publication fail-closed tests pass.
- Public/private query isolation is proven. No public launch until guest route/search/index/sitemap/CDN purge and media security are implemented.

## Local source/static checks

See `BUILD_EVIDENCE_v3_13.md`. Static validators can prove inventory/patterns only; they do not replace Composer, PostgreSQL, Laravel, PHPUnit or hosted CI.

## Open decisions (do not invent)

- Supabase project regions and legal/data-residency approval by country.
- Global identity/control plane, country registry and cross-country user mapping.
- Object storage, CDN, media transcode/malware scanning and backups.
- Marketplace-capable payments, seller payouts, courier and COD services per country.
- Tax/e-invoice and accounting treatment per legal entity.
- AI artifact/license, voice-pack and model hosting choices.
- Subscription prices, module limits, included quotas, overage and enterprise terms.
- Windows local PostgreSQL installer/service lifecycle and certified POS hardware.


## v3.16 required dependency corrections

- M0/M1 owns the first version of data classification, privacy hooks, fail-closed entitlements, shared UX state, audit/correlation, idempotency/observability and CI/test policy; these controls are extended by all later milestones.
- M2 builds identity/session/onboarding shells only; APP-001..004 user journeys are accepted in their actual client milestones.
- M5 owns signed offline quota lease issue/renew/expiry/revoke; M6 consumes and reconciles.
- M7 owns supplier bills and source documents; M11 owns AP/GL posting and reconciliation.
- M8 owns loyalty/customer event contracts; M9 owns order/refund integration; M11 owns stored-value accounting.
- M9 owns seller subledger/reserve/eligibility/payout instruction; M10 owns provider payout execution and confirmation.
- M1 defines the versioned tax snapshot contract; M6/M9 consume it; M11 completes statutory tax capabilities.
- M9 owns wishlist and review CRUD/verified-purchase eligibility/human moderation; M13/M14 certify multilingual sentiment.
- MIG-001..004 start in M2 and are extended by M3/M4/M7/M8/M11; MIG-005/006 are M12 advanced migration.
- Current functional baseline: 161 requirements (158 MUST, 3 SHOULD). See `REQUIREMENT_TRACEABILITY_v3_16.csv`.
