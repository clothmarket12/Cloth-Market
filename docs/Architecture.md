# High-Level Architecture — ClothMarket

**Derived from:** SRS-ClothMarket.md (requirements), MVP-Scope.md (milestones). This document proposes the technology stack and system architecture for implementation. Stack choices are proposals pending your confirmation (see §14).

## 1. Purpose & Principles

Design principles, in priority order:

1. **Money & stock correctness** — transactions, idempotency, append-only ledgers; no lost or double-charged sales.
2. **Tenant isolation as a hard boundary** — enforced in depth, tested automatically (SRS NFR-014, BR-01/02).
3. **API-first** — every capability exposed via the versioned API the web/mobile clients consume.
4. **Cost-efficient at launch** — sized for 1,000 shops, 5M orders/year (NFR-007), with a documented growth path.
5. **Simple enough for a small team** — modular monolith over microservices until scale demands otherwise.

## 2. Proposed Technology Stack

| Layer | Choice | Rationale (vs alternatives) |
| --- | --- | --- |
| Backend | Node.js 20 + TypeScript, NestJS modular monolith | One deployable; strong typing; module boundaries keep a later split into services possible. Avoids distributed-systems cost at MVP scale. |
| Database | PostgreSQL 16+ (18 in local dev) | Transactional integrity for money/stock, row-level security (`FORCE ROW LEVEL SECURITY` across all 20 tenant tables), full-text + trigram search (sufficient for P1). |
| Cache / sessions / rate limits | PostgreSQL-persisted tables (`refresh_sessions`, `otp_challenges`, `otp_rate_windows`, `elevation_tokens`, `checkout_idempotency`) with optional Redis acceleration | Sessions, rate limits, single-use elevation tokens, idempotency cache. |
| Job queue | PostgreSQL Transactional Outbox (`outbox_events` + `OutboxWorkerService` with `FOR UPDATE SKIP LOCKED`) | Notifications, CSV exports, dunning schedule, webhooks (BR-18). |
| Web — shop dashboard & admin | React 19 + TypeScript + Vite, TanStack Query, shared component library with RTL support | Fast SPAs from one design system; Urdu RTL built in from day one. |
| Web — customer storefront | Next.js 16 (SSR/ISR) | SEO and sub-2.5 s LCP on 4G (NFR-002); per-shop pages pre-rendered. |
| Mobile | Flutter (Dart) | One codebase for Android/iOS; mature barcode scanning (mobile_scanner with MLKit/ZXing), Bluetooth thermal printing (esc_pos_utils), offline SQLite via drift for the P2 POS queue. |
| Object storage | S3-compatible bucket + CDN | Product images, invoice PDFs, label PDFs. |
| Search (P2 marketplace) | PostgreSQL FTS first; OpenSearch when cross-shop scale requires | Defer infrastructure until FR-MKT demands it. |
| Observability | OpenTelemetry → Grafana + Prometheus + Loki | Logs, metrics, traces; alerting on error rate, p95 latency, queue depth. |
| Infrastructure | Docker, Kubernetes (or managed container service), Terraform, GitHub Actions | Reproducible environments; blue-green deploys; infrastructure as code. |
| Payments | Gateway **adapter interface** + one provider implementation (contract TBD) | Swap/join providers without touching order flows (SRS open question 2). |
| Messaging | Notification service fronting SMS provider, WhatsApp Business Cloud API, SES/SMTP, FCM/APNs | Bilingual templates centralized (FR-NTF-002). |

> **Implementation status (audit Phase 0–5):** of the above, currently implemented
> are PostgreSQL 16 (RLS fail-closed, all tenant tables), the transactional
> outbox worker, React+Vite web apps, the Next.js storefront (the home page is
> server-rendered via cms-008 with fetch-level revalidate 300; shop/product
> pages are server-rendered with per-shop metadata + ISR revalidate 60s;
> checkout has a server-rendered shell with client interactivity), and the
> Flutter app, and local uploads (S3 optional via env). NOT yet implemented:
> Redis acceleration, TanStack Query (web apps use fetch),
> OpenTelemetry/Grafana/Prometheus, Docker/Kubernetes/Terraform,
> the real SMS/payment/courier gateway providers (adapter seams + console
> fallbacks only), drift/SQLite offline POS, and the worker fleet
> (single-process outbox worker).

## 3. System Context
```
Shop staff ── Android / iOS app ──┐
Shop owner ── Shop dashboard (web)──┤
Customers ── Storefront (web) ──────┼──▶ ClothMarket API ──▶ PostgreSQL
Platform admin ── Admin console ─────┤      │   │
                                    │      │   ├──▶ Redis (cache/sessions)
                                    └──────┘   ├──▶ Worker fleet (BullMQ jobs)
                                               ├──▶ Object storage + CDN
                                               ├──▶ Payment gateway (adapter)
                                               ├──▶ Notification service → SMS/WhatsApp/Email/Push
                                               └──▶ Courier APIs (P2)
```

## 4. Backend Module Map

The modular monolith is organized as NestJS modules mapped 1:1 to backlog epics:

| Module | Owns | Key external events emitted |
| --- | --- | --- |
| IdentityModule | Users, OTP, sessions, RBAC, PIN elevation | user.registered, staff.invited |
| TenantModule | Shops, settings, slugs, tax classes, approval | shop.approved, shop.suspended |
| BillingModule | Plans, subscriptions, dunning, suspension | subscription.activated, subscription.suspended |
| CatalogModule | Products, variants, stock ledger | stock.adjusted, stock.low |
| BarcodeModule | Barcode lookup, label rendering/printing | label.printed |
| PosModule | Carts, checkout transaction, returns, Z-report | sale.completed, return.created |
| OrderModule | Orders, statuses, reservations, timeline | order.placed, order.status_changed |
| ShippingModule | Zones, fulfillment, tracking, COD reconciliation | order.shipped, order.delivered |
| PaymentModule | Gateway adapter, webhooks, refunds, commission ledger | payment.confirmed, refund.completed |
| CrmModule | Customers, addresses, notes | customer.merged |
| ReportModule | KPIs, report exports | — |
| AdminModule | Shop management, support access, disputes, moderation, audit queries | admin.accessed_tenant |
| NotificationModule | Templates (EN/UR), channels, delivery log | notification.sent |
| AuditModule | Append-only audit sink | — |

Inter-module communication is via in-process domain events; anything that must survive a crash (notifications, webhooks, exports) flows through an **outbox table** to the worker fleet.

**Outbox payload data classification (SEC-013):** `outbox_events.payload` is classified *non-PII* by construction. Notification events carry only `{notificationId, tenantId, lang}` — the worker re-reads the persisted `notifications` row (recipient, template, body) at dispatch time (platform rows via the `platform_read_notification` SECURITY DEFINER helper). Webhook events carry business identifiers (order number, totals, tracking) but never customer names, addresses, or phone numbers; the delivery endpoint itself is HTTPS + HMAC-signed.

Maintenance loops run in-process: the audit flusher and the outbox poller always run; the AdminModule dunning scheduler is opt-in via `DUNNING_SCHEDULER_ENABLED` (default 24h interval, on-boot catch-up pass). The dunning pass itself executes as the idempotent `platform_run_dunning()` SECURITY DEFINER function (migration 033), so concurrent runs in a multi-instance deployment settle on the same state. The notifications retention pass is likewise opt-in via `NOTIFICATIONS_RETENTION_ENABLED` (default 24h interval, on-boot catch-up) and executes the idempotent `prune_notifications()` SECURITY DEFINER function (migration 055); the broader retention pass (`RETENTION_SCHEDULER_ENABLED`: outbox done 7d / failed 90d, read notifications 12m, audit_log 2y) runs the `prune_outbox_events()` / `prune_read_notifications()` / `prune_audit_log()` pruners from migration 058 (DB-019).

## 5. Multi-Tenancy Strategy

- **Shared schema, scoped by tenant_id** on every tenant row. Isolation is enforced in four layers:
  1. JWT carries the tenant claim for shop-scoped tokens;
  2. request middleware injects a tenant context object — handlers never receive raw tenant IDs;
  3. repositories filter by tenant automatically (no raw SQL without the scope);
  4. PostgreSQL **row-level security** as defense-in-depth.
- **Public storefront** requests resolve the tenant from the slug (BR-14) and touch only published projections.
- **Platform Admin** tokens carry no tenant. Support access issues a **short-lived scoped token (max 15 min)** via POST /admin/shops/{id}/support-session, which requires a reason and writes an audit record (BR-03, FR-ADM-001).
- **Rationale:** at 1,000 tenants, schema-per-tenant or database-per-tenant multiplies migration and operational cost with no benefit; RLS plus the automated cross-tenant test suite (NFR-014) provides the required assurance. If a later tenant grows huge, that tenant can be moved to its own schema behind the same repository layer.
- **PII:** CNIC encrypted per-field (AES-256, KMS), masked in UI (NFR-025).

## 6. Data Integrity & Consistency

- **Money** is integer paisa everywhere; PKR formatting happens only at display (NFR/§7.2 SRS).
- **POS checkout is one database transaction:** stock deduction with row locks, order insert, invoice sequence allocation, payment records, audit events — all-or-nothing (FR-POS-005, BR-04/05).
- **Invoice numbering:** per-tenant sequence with gap tolerance for voids; a consumed number is never reused (BR-09).
- **Idempotency:** Idempotency-Key header required on checkout/payment/refund; stored responses are replayed on retry (NFR-013).
- **Online order stock:** stock deducts immediately at checkout (line status `deducted`) and is `restored` when a line is fully returned/cancelled; no reservation window exists in the built system (FR-ORD-003; the built system deviates from BR-05's reservation wording).
- **Outbox pattern** for every external effect, so a crashed request never loses a notification or webhook (BR-18).

## 7. Barcode & Printing Subsystem

- **Scan path (mobile):** camera frames → mobile_scanner (MLKit on Android, Vision on iOS) → code + symbology → GET /barcodes/lookup → variant added to cart. P1 requires connectivity; the P2 offline build adds a local barcode index cache.
- **Label rendering (server-side):** a label composer renders Code 128 labels from templates (40×25 mm, 30×20 mm) into ESC/POS bitmaps, ZPL, or A4 PDF (FR-BAR-003/005).
- **Print driver abstraction:** Bluetooth ESC/POS (thermal label/receipt printers), network ZPL, and PDF download behind one interface, so shops use whatever hardware they own (SRS §5.2).
- **Data model:** per-tenant barcodes table enforcing BR-07 uniqueness rules in the database, not in code.

## 8. Payments & Commission

- **Gateway adapter interface:** createCharge, refund, verifyWebhook, reconcile. The contracted Pakistani PCI-DSS gateway (JazzCash/Easypaisa/cards) is one implementation; adding a second provider is configuration, not rework (FR-PAY-001).
- **Webhook receiver:** signature verification → idempotent state transition pending → paid/failed → domain events; failure handling queues for reconciliation with mismatch flags (FR-PAY-002/006).
- **Commission ledger:** computed per delivered order (BR-16) into immutable monthly statements; payouts are admin-executed in P1 (FR-PAY-005).
- **Subscription billing:** BullMQ repeatable jobs drive the dunning calendar (days 1/3/5 → suspension day 7 → grace) per BR-13, emitting audit events at every step.

## 9. Security Architecture

- **AuthN:** phone OTP and password flows; short-lived access JWTs + refresh rotation; device session listing; TOTP 2FA mandatory for platform admins, enforced at token issuance and rotation (FR-AUTH-001/002/007, adm-01).
- **AuthZ:** RBAC middleware evaluating role + tenant scope + staff permission set per request; PIN-verified elevation tokens for sensitive POS operations (BR-10, FR-AUTH-005).
- **Isolation enforcement chain** (see §5) is covered by an automated cross-tenant test suite in CI — a failed isolation test blocks release (NFR-014).
- **Audit:** append-only table (the app role has no UPDATE/DELETE grants on it), 2-year retention, admin export (BR-03, NFR-019).
- **Application security:** OWASP ASVS Level 2 checklist; CSP + HSTS; Redis-backed rate limits and brute-force lockout; WAF; dependency scanning in CI (`pnpm audit` in `.github/workflows/security.yml`, plus Dependabot and CodeQL — see `.github/workflows/codeql.yml`); quarterly penetration test (NFR-014–021). WAF/Redis remain target-state.
- **Secrets:** KMS/vault-managed; production access via SSO with audit.

## 10. Offline POS (P2)

- Flutter device store (drift SQLite): product/barcode snapshot, carts, and a queued-sales table capped at 200 (NFR-033).
- **Sync protocol:** every offline sale carries a device-generated UUID; replay occurs in creation order; the server dedupes by UUID; stock conflicts surface in a dashboard warning queue, never silently overwrite (BR-15).

## 11. Environments, CI/CD & Ops

> **Implementation status (audit Phase 0–5):** this section describes the TARGET
> production topology. As shipped in this repository, the platform runs on:
> Docker Compose Postgres (dev), one Node API process, three web dev servers,
> the Flutter app, and GitHub Actions CI (lint/type/test/build + e2e + browser
> + Flutter gates, plus dependency audit, secret scanning, CodeQL, workflow
> lint and a weekly backup/restore drill). Release artifacts + SBOM are built
> on tags (`.github/workflows/release.yml`). Kubernetes/Terraform, Redis, KMS,
> managed HA Postgres, blue-green deploys, provider PITR/WAL archiving, and
> container images remain PLANNED but NOT provisioned — no Dockerfiles, IaC, or
> k8s manifests exist in the repo yet. See docs/Deployment-Runbook.md for what
> can actually be deployed today.

- **Environments:** dev, staging (production-like), production (blue-green). GitHub Actions pipeline: lint/type/test → build → deploy; database migrations use expand/contract.
- **Feature flags:** all admin-gated capabilities (plans, gateway, couriers, marketplace) ship behind flags (NFR-030).
- **Backups:** WAL archiving + daily full + point-in-time recovery (RPO ≤ 1 h); quarterly restore drill; 99.5 % availability via redundant API pods and managed HA database (NFR-010/011).
- **Alerting:** error rate, p95 latency, queue depth, gateway webhook failures, and failed billing jobs page the team.

## 12. Scalability Path

1. MVP: single region, 3–5 API pods, one HA PostgreSQL, Redis, worker fleet.
2. Growth levers, in order: read replicas for storefront/reports → catalog read caching → queue-heavy exports → OpenSearch for marketplace discovery → hash-partition top tables by tenant → extract Payment and Search as services.
3. Multi-country (P3): region-per-country deployment behind the same API contract; multi-currency stays a display+ledger concern.

## 13. Milestone → Infrastructure Mapping

| Milestone | New infrastructure |
| --- | --- |
| M1 Foundations | CI/CD, Postgres + RLS + audit sink, KMS, auth, feature-flag service |
| M2 Catalog & barcodes | Object storage + CDN, label composer, print drivers |
| M3 POS & invoices | Checkout transaction, idempotency store, receipt templates |
| M4 Storefront & orders | Gateway adapter + webhook receiver, outbox/notification workers |
| M5 Billing & admin | Billing jobs, analytics dashboards, observability dashboards |

## 14. Open Technical Decisions (need your confirmation)

1. **Flutter** for mobile (recommended) vs React Native.
2. **Next.js** for the storefront (recommended) vs plain Vite SPA.
3. **Monorepo** layout: pnpm workspaces (web/api) + Melos (Flutter) in one repository (recommended).
4. Hosting region — blocked on the data-residency decision (SRS open question 4; nearest options: AWS me-south-1 Bahrain, AWS me-central-1 UAE, or a Pakistan-region managed provider).
5. Final payment gateway provider — the adapter makes this non-blocking for development.
