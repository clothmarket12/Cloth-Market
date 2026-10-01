# MVP Scope — ClothMarket (Phase 1)

**Derived from:** [SRS-ClothMarket.md](<SRS-ClothMarket.md>) — the authoritative source. This document extracts the P1 (MVP) scope for estimation and sprint planning.

## 1. MVP Goal

A launchable product for clothing shops in Pakistan: a shop can onboard, activate a trial, build a barcoded inventory, run POS sales with invoices, and sell online through its storefront (COD + prepaid) — all paid for by subscription.

**Success metrics (launch targets):**

| Metric | Target |
| --- | --- |
| Time from shop approval to first sale | ≤ 1 hour |
| Trial → paid conversion | ≥ 25% |
| Cash sale duration at POS | ≤ 30 s (staff, no training) |
| Barcode scan → item in cart | < 1 s (p95) |
| Storefront page load (4G) | < 2.5 s |

## 2. In Scope (by module)

| Module | MVP capabilities | FR refs |
| --- | --- | --- |
| Tenancy & subscriptions | Isolated tenants, configurable plans, 14-day trial, PKR gateway billing, upgrade/downgrade, dunning → suspension → grace → deletion, server-side limits | FR-SUB-001…012 |
| Identity & access | Phone OTP login, multi-role accounts, staff invitations, PIN-gated sensitive ops, server-side RBAC, admin 2FA | FR-AUTH-001…007 |
| Onboarding & storefront | Wizard + KYC-lite + slug, approval workflow, storefront branding, shop settings (tax classes, invoice numbering, thresholds) | FR-ONB-001…005 |
| Catalog & inventory | Categories, products with images/prices/tax, size/color variant matrix, stock adjustments + immutable ledger, low-stock alerts, search/filters/bulk, CSV import/export | FR-CAT-001…007 |
| Barcodes & labels | Camera/HID scan lookup, unknown-scan create-product, Code 128 label generation (single/batch, thermal or A4 PDF), attach manufacturer EAN-13/UPC-A | FR-BAR-001…006 |
| POS | Cart (scan/SKU/search), discounts with PIN threshold, cash/card/JazzCash/Easypaisa + split payment, holds, atomic stock+invoice+receipt completion, returns with credit notes, Z-report | FR-POS-001…008 |
| Invoices | Per-shop numbering, tax breakdown, PDF + thermal, share via WhatsApp/SMS/email, credit notes, history/reprint/void, QR code | FR-INV-001…005 |
| Orders & fulfillment | Full status model + timeline, reservation/deduction rules, cancellations with auto refunds, order search, partial fulfillment/refunds, delivery zones, manual courier tracking, COD reconciliation, pickup OTP | FR-ORD-001…007, FR-SHP-001…004 |
| Payments & payouts | One PCI-DSS gateway (tokenized cards, JazzCash, Easypaisa), status + reconciliation, refunds, configurable commission shown per order, monthly payout statements | FR-PAY-001…006 |
| Customer storefront | Storefront pages, search/filters, persistent cart, guest/registered checkout (COD/prepaid), order tracking, account history/addresses | FR-STF-001…006 |
| Customer management | Per-shop customer list, details, dedupe/merge, quick-add at POS | FR-CRM-001…003 |
| Notifications | Email/SMS/WhatsApp/push, bilingual trigger templates, delivery logs, customer preferences | FR-NTF-001…004 |
| Reports | Shop dashboard KPIs, report suite (sales, inventory, tax, customers, refunds) with CSV/PDF, admin analytics (MRR, churn, GMV, commission) | FR-RPT-001…003 |
| Admin panel | Shop management with audited support view, lifecycle actions, plan/subscription management, user management, disputes, moderation, platform settings, audit log | FR-ADM-001…009 |
| Mobile apps | Android/iOS: login, POS with camera scan, inventory + label printing, orders/fulfillment, dashboard KPIs, notifications (Android 8.0+/iOS 13+) | FR-APP-001…006 |
| Localization | English + Urdu (RTL), PKR/date/timezone formatting, externalized strings | FR-LOC-001…003 |
| Platform foundations | Tenant-isolation tests in CI, append-only audit log, CI/CD + observability + backups (99.5% availability, RPO 1h/RTO 4h) | NFR-010…031 |

## 3. Explicitly Deferred (not in MVP)

| Deferred item | Ships in | Defined in |
| --- | --- | --- |
| Cross-shop marketplace discovery | P2 | FR-MKT-001…007 |
| Courier API integration (booking/labels/webhooks) | P2 — MVP uses manual tracking numbers | FR-SHP-005 |
| Offline POS queue | P2 | FR-POS-009, BR-15, NFR-033 |
| Public API + webhooks | P2 | FR-API-001…004 |
| Loyalty points, store credit, returns portal | P2 | FR-CRM-005, FR-PAY-007, FR-ORD-008 |
| Support tickets, scheduled reports | P2 | FR-ADM-010, FR-RPT-004 |
| Recommendations, custom domains, multi-country, payouts automation | P3 | §2.7 SRS |

## 4. MVP User Journeys (test scenarios)

1. **Onboard & first sale** — owner signs up (OTP) → wizard → admin approval → trial → product + variants → label print → POS scan → cash sale → invoice shared.
2. **Online COD order** — guest browses storefront → cart → COD checkout with zone charge → shop confirms → manual tracking entry → delivered → COD reconciled → commission recorded.
3. **Prepaid order & auto refund** — JazzCash checkout → webhook confirm → stock reserved → shop cancels → gateway refund ≤ 7 days.
4. **Subscription lifecycle** — trial ends → subscribe → renewal fails → dunning → suspension (read-only) → reactivation on payment.
5. **Admin support** — dispute raised → audited support view (reason logged) → resolution → both parties notified.
6. **Inventory day** — stock adjustments, low-stock alert, label reprint, Z-report at close.

## 5. Release Criteria

See SRS §10.1. In short: every module above must pass its Must-P1 FRs; automated cross-tenant isolation tests and a penetration test must pass; performance budgets NFR-001…005 must be met on target devices; English + Urdu (RTL) must ship complete.

## 6. Decisions Needed Before Build Starts

**Blocking:**
1. Payment gateway contract (JazzCash/Easypaisa/cards) — SRS open question #2.
2. Platform domain name — #1 (assumed clothmarket.pk).
3. Hosting region / data residency — #4.

**Non-blocking (configurable later, but set defaults):**
4. Plan names, PKR pricing, limits, commission % — #5.
5. FBR tax classes per category — #8.
6. KYC depth (manual vs verification service) — #6.
7. POS language default (bilingual vs Urdu-first) — #7.

## 7. Suggested Build Milestones

| Milestone | Contents | Exit criterion |
| --- | --- | --- |
| **M1 — Foundations** | Tenancy, auth/RBAC, audit log, isolation tests, CI/CD, observability | Cross-tenant test suite green; admin 2FA works |
| **M2 — Catalog & barcodes** | Products, variants, stock ledger, label generation/printing, scan lookup | Label printed → scan adds correct variant < 1 s |
| **M3 — POS & invoices** | Cart, payments, atomic completion, receipts, credit notes, Z-report | Full cash + split-payment sale passes UC-02 |
| **M4 — Storefront & orders** | Storefront pages, cart/checkout (COD + gateway), order lifecycle, manual shipping, COD reconciliation, commission | UC-03 and UC-04 pass end-to-end |
| **M5 — Billing & admin polish** | Plans/subscription/dunning/suspension, admin panel, reports, notifications, bilingual UI | UC-01, UC-05, UC-06 pass; MVP release criteria met |

**Pilot plan (after M5):** 5–10 real shops, 2 weeks, success = median time-to-first-sale ≤ 1 h and zero cross-tenant incidents.

## 8. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Gateway contract delays M4 | Start gateway onboarding during M1; abstract payment provider behind an interface |
| Manual-only shipping limits growth | Keep tracking fields generic so courier APIs plug in at P2 |
| CNIC handling compliance | Store encrypted, masked display, KYC depth configurable |
| Tax-rate changes | Tax classes are configuration, not code |
| Shop connectivity flakiness | Graceful retries in P1; offline queue in P2 |
