# Database Schema — ClothMarket

**Source of truth for DDL:** apps/api/migrations/001_initial_schema.sql (PostgreSQL 16).
This document explains the design decisions behind the schema.

## 1. Design Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Engine | PostgreSQL 16 | Transactions for money/stock, row-level security, trigram search, JSONB flexibility |
| Money | integer paisa as bigint | No floating-point rounding; PKR formatting only at display (SRS §7.2) |
| IDs | UUID primary keys | Unguessable tenant-visible IDs (SRS §3.8) |
| Naming | snake_case in DB, camelCase in API/TS | Conventional mapping via ORM naming strategy |
| Flexible fields | JSONB for settings, addresses, tax_breakdown, timeline, snapshots | Shapes evolve without migrations; validated at the application layer |
| Soft delete | tenants.deleted_at | Grace-period semantics per BR-13 |
| History | append-only stock_movements and audit_log; order_items snapshot name/sku/price | Ledger integrity; edits to products never rewrite past sales |
| Reserved words | none shadowed | — |

## 2. Entity-Relation Overview

```
plans 1─n subscriptions n─1 tenants 1─n role_assignments n─1 users
tenants 1─n { categories, customers, products, orders, invoices, payments,
              shipments, notifications, stock_movements, barcodes }
products 1─n variants 1─n barcodes · variants 1─n stock_movements
orders 1─n order_items n─1 variants · orders 1─n invoices · orders 1─n shipments
```

All tenant-scoped rows carry tenant_id and are covered by row-level security (section 4). Platform-level tables (users, plans, tenants, subscriptions, role_assignments) are controlled by the application role plus code-level scoping.

## 3. Tenant Isolation (4 layers, Architecture.md §5)

1. **JWT tenant claim** — shop-scoped tokens carry the tenant id.
2. **Middleware context** — apps/api/src/common/tenant/tenant-context.ts wraps each request.
3. **Repository scoping** — queries are always built through the tenant-scoped repository.
4. **Row-level security** — the migration enables RLS on all tenant-scoped tables. The API sets the context once per request:

```sql
SELECT set_config('app.tenant_id', '<tenant-uuid>', true);
```

- Unset or empty context → policies evaluate to NULL (NULLIF guard on the GUC) → **fail-closed** (no rows). The API scopes each repository operation in one transaction with a transaction-local set_config, so pooled connections never leak tenant context.
- Admin support sessions set the context to the target tenant and are audited (BR-03).
- notifications allow tenant_id IS NULL (platform announcements) alongside tenant rows.
- audit_log is INSERT-only for the application role (BR-03, NFR-019); no UPDATE/DELETE grants exist, so tampering requires database-admin access, which is logged separately.

## 4. Order & Invoice Numbering (BR-09)

Numbering uses tenant_sequences + next_tenant_seq():

- The first call for a (tenant, kind) returns 1; each later call increments atomically under the row lock.
- The application formats the human number (e.g., prefix + year + zero-padded sequence: INV-2025-000457) and stores both number (unique per tenant) and sequence.
- Voiding keeps the number and the sequence is never reused (BR-09).
- The function is called inside the checkout transaction, so an invoice number is only consumed when the sale commits.
- Decision (DB-020): numbering stays gapless per BR-09. Allocation happens at document insert, after all stock row locks, so the (tenant_id, kind) row lock is held only for the insert-to-commit tail and every flow takes variant row locks before the sequence row lock (removes the POS/storefront variant/sequence lock-ordering hazard; a same-phone concurrent POS+storefront checkout can still cycle on the customer row, bounded by the withTx serialization retry). Gap-tolerant per-tenant PostgreSQL sequences were considered and rejected: they would make aborted checkouts consume numbers, changing the documented gapless guarantee ("a consumed number is never reused" would still hold, but aborted checkouts would leave gaps).

## 5. Stock Consistency (BR-05, FR-ORD-003)

- order_items.status reflects immediate deduction (no reservation window): both checkout flows insert items `deducted`; a fully returned/cancelled line becomes `restored`. The enum members `reserved` and `refunded` exist only for compatibility and are never written by the API.
- The POS checkout runs in one transaction: row-locked stock decrement, order insert, invoice sequence consumption, payment insert, outbox rows (Architecture.md §6).
- Negative stock is allowed only via the PIN-gated override path (BR-05); the stock_movements ledger records every delta with reason, reference, and staff.

## 6. Barcode Uniqueness (BR-07)

Two partial unique indexes:

- barcodes_internal_uniq — (tenant_id, code) WHERE type = 'Code128': internal labels are unique per shop.
- barcodes_external_uniq — (tenant_id, code) WHERE type <> 'Code128' AND is_active: a manufacturer EAN-13/UPC-A maps to at most one active product per shop; the same code may exist in other shops, and re-attaching after deactivation is allowed.

## 7. Search Strategy

- P1: pg_trgm GIN index on products.name plus exact indexes on SKU/barcode — sufficient for per-shop catalog search (FR-CAT-006) and POS scan lookup (FR-BAR-001).
- P2: add a Postgres full-text index for descriptions; introduce OpenSearch only if cross-shop marketplace search (FR-MKT-001) outgrows Postgres (Architecture.md §12).

## 8. Retention & Deletion (BR-13)

- Suspension and grace are state on tenants.status + subscriptions.status; deletion is soft (deleted_at).
- A scheduled worker purges tenants whose grace period expired: tenant-scoped rows are deleted (or anonymized), audit_log rows are retained for 2 years.
- users and audit_log keep no FK to tenants so history survives deletion.
- dash-08: subscriptions.status additionally takes `pending_payment` (migration 048): a self-serve paid plan request captures the merchant's payment reference WITHOUT entitlements; `POST /admin/shops/:shopId/subscription/verify` promotes it to `active` (and cancels the superseded effective row). `getSubscription` stays effective-only for limit enforcement; `GET /subscriptions/me` uses the latest effective-or-pending row.
- DB-019 (migrations 058/059): a scheduled retention pass prunes terminal outbox rows (done 7 days, failed 90 days, on `updated_at`), read notifications older than 12 months (SRS §7.3) and `audit_log` rows older than 2 years (BR-03) — pruners `prune_outbox_events` / `prune_read_notifications` / `prune_audit_log` are SECURITY DEFINER (the app role has no DELETE grants on outbox_events and audit_log) and batched (1000 rows/loop). Notifications additionally have a dedicated pass (`prune_notifications()`, migration 055): read ≥ 90 days, any ≥ 365 days.
- The BR-03 export (`GET /admin/audit-log?format=csv`) runs against live data before the 2-year purge; env flags and cadence are documented in Deployment-Runbook.md.

## 9. Migration Tooling (as implemented)

`apps/api/scripts/migrate.ts` applies the hand-written SQL files in `apps/api/migrations/` in filename order:

- `pnpm --filter @clothmarket/api migrate` — fresh-DB baseline (001, 003..012); skips 002 (psql `\gexec` dev setup) and the superuser batch.
- `pnpm --filter @clothmarket/api migrate:super` — everything including 013–016 (fresh DB).
- `pnpm --filter @clothmarket/api migrate:super-only` — only the superuser batch (for an already-migrated DB).
- Superuser mode connects with `PG_SUPER_URL` (falls back to `DATABASE_URL`, which in CI is already a superuser).

Rules:

- One migration per change, reviewed; expand/contract for column changes (NFR-030).
- CI applies the full chain against a throwaway database, then runs the e2e suite (`docs`/`.github/workflows/ci.yml`).
- Never edit an applied migration; append a new one.

### Applied migrations beyond the baseline

| File | What it adds | Run as |
|------|--------------|--------|
| `012_checkout_idempotency.sql` | `checkout_idempotency` (PK tenant_id+key, response jsonb, FORCE RLS) + `order_item_returns` (per-line returned qty) | app role OK |
| `013_least_privilege_grants.sql` | Revokes blanket grants; platform tables read-only (`tenants`, `users`, `plans`, `role_assignments`, `outbox_events`), `subscriptions`/`tenant_sequences` DML, `audit_log` append-only, tenant tables RLS-scoped DML | postgres superuser |
| `014_marketplace_city.sql` | `marketplace_search(q, limit, city)` with the city filter + `image` column in SQL; drops legacy overloads (signature/return-type changes cannot be REPLACEd) | postgres superuser |
| `015_admin_set_shop_status.sql` | SECURITY DEFINER `admin_set_shop_status` — the only app-role path that mutates `tenants` | postgres superuser |
| `016_staff_grants.sql` | `INSERT/UPDATE` on `users` + DML on `role_assignments` for the staff feature | postgres superuser |

TypeORM entity mapping (when entities are written): snake_case naming strategy, money columns as bigint, JSONB columns typed, enums as string unions (keep Postgres enum types aligned with packages/shared/src/contracts.ts).

### TOTP 2FA (FR-AUTH-007)

`users.totp_secret` stores the confirmed (active) base32 TOTP secret (RFC 6238, HMAC-SHA1, 30 s step, ±1 window); `users.pending_totp_secret` holds a secret issued but not yet confirmed at first login. Enrollment (`POST /auth/2fa/enroll`) sets a pending secret; a non-null secret turns on the second factor at OTP login (`POST /auth/otp/verify` requires the `totp` field; `401 TOTP_REQUIRED`/`TOTP_INVALID`). `POST /auth/2fa/disable` clears it after proving the current code — except for platform admins, who get a clean `403 PLATFORM_ADMIN_TOTP_REQUIRED` (migration 036 adds `users_platform_admin_requires_totp`, a CHECK requiring an active or pending secret for every platform admin).

Platform admins (DB-001 / adm-01): no seeded admin exists; provision out-of-band with `pnpm --filter @clothmarket/api admin:provision` (`PLATFORM_ADMIN_PHONES`), which writes a pending secret. `POST /auth/otp/verify` and `POST /auth/refresh` refuse platform-admin tokens until a secret exists (`403 TOTP_ENROLL_REQUIRED` carrying a 900s `totp_enroll` JWT usable only on `/auth/2fa/enroll|status|verify`); a pending secret is confirmed by the first successful login.

## 10. Next Schema Steps

1. Seeds: default plans, demo tenant, admin user (dev-only script).
2. Migrations for P2: marketplace discovery tables (shop catalog search materialization), loyalty points, store credit ledger, support tickets.
3. Performance: consider composite indexes after load testing M3/M4 flows.
