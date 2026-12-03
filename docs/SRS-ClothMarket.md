# Software Requirements Specification (SRS) — ClothMarket (commerce core of ClothHub)

**Version:** 1.4 (As-Built)
**Product:** ClothHub — Multi-tenant SaaS marketplace for clothing shops in Pakistan (codebase/repo: ClothMarket). Unified per owner decision 2026-12-04; this document is the as-built specification of the commerce core (`apps/api`, NestJS + PostgreSQL). The owner-approved product baseline is Master SRS v3.5 (161 requirements, SRS-APP-000 dated 2026-12-04) in `02_SPECIFICATIONS/`; the Laravel services API (`03_CODE/laravel-api`) is governed by the v3.19 control pack.
**Date:** 2026-12-04
**Status:** Reflects the IMPLEMENTED platform — four full-platform technical audits (93 + 48 + 39 + 37 findings, all fixed and adversarially re-verified) and the master CI all-green baselines. Where the 1.0 draft was aspirational, this revision records the as-built behavior.

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [Overall Description](#2-overall-description)
3. [Roles and Permissions](#3-roles-and-permissions)
4. [Functional Requirements](#4-functional-requirements)
   - 4.1 Subscriptions & Multi-Tenancy
   - 4.2 Identity & Access Management
   - 4.3 Shop Onboarding & Storefront
   - 4.4 Catalog & Inventory
   - 4.5 Barcode System
   - 4.6 Point of Sale (POS)
   - 4.7 Invoices & Receipts
   - 4.8 Customer Storefront
   - 4.9 Marketplace Discovery
   - 4.10 Orders & Lifecycle
   - 4.11 Shipping & Fulfillment
   - 4.12 Payments & Payouts
   - 4.13 Customer Management
   - 4.14 Analytics & Reports
   - 4.15 Admin Panel
   - 4.16 Notifications
   - 4.17 Mobile Applications
   - 4.18 Localization
   - 4.19 Integrations & APIs
5. [External Interface Requirements](#5-external-interface-requirements)
6. [Non-Functional Requirements](#6-non-functional-requirements)
7. [Data Requirements](#7-data-requirements)
8. [Business Rules](#8-business-rules)
9. [Use Cases](#9-use-cases)
10. [Acceptance Criteria & Roadmap](#10-acceptance-criteria--roadmap)
11. [Open Questions](#11-open-questions)
Appendix A: Revision History

---

## 1. Introduction

### 1.1 Purpose

This document specifies the functional and non-functional requirements for **ClothMarket**, a subscription-based SaaS platform for clothing shops in Pakistan. Shop owners create accounts, manage inventory with barcode scanning and label generation, create orders and invoices at the point of sale (POS), sell online through a platform-hosted storefront (no domain purchase required), and ship orders. Customers shop on per-shop storefronts and through platform-wide discovery. A platform admin panel manages all shops, customers, subscriptions, and platform settings.

**Audience:** product owner, developers, QA engineers, designers, and investors. This SRS is intended to be complete enough that implementation can proceed without further product decisions.

### 1.2 Product Vision

> Every clothing shop in Pakistan runs on ClothMarket — inventory, barcode labels, POS invoices, an online storefront, and deliveries in one subscription — without buying a domain or hiring developers.

**Platform value proposition:** shops pay a subscription (no per-domain cost, no hosting cost); the platform earns from subscriptions and an optional configurable commission.

### 1.3 Scope

**In scope (v1.0):**

- Multi-tenant SaaS platform; each shop is an isolated tenant.
- Subscription plans, billing in PKR, trial, plan limits, suspension flow.
- Roles: Platform Admin, Shop Owner, Shop Staff (optional), Customer (guest/registered).
- Shop onboarding, storefront slug under the platform domain, basic branding.
- Catalog & inventory management (clothing taxonomy, variants, SKUs, stock).
- Barcode generation/printing and camera-based scanning.
- POS: walk-in sales, discounts, holds, refunds, receipts.
- Invoices & receipts with tax breakdown, sharing via WhatsApp/SMS/email.
- Customer storefronts (browse, cart, guest checkout, COD/prepaid, tracking).
- Cross-shop marketplace discovery (Phase 2).
- Orders & lifecycle, shipping & fulfillment with courier integration (Phase 2), COD.
- Payments via PCI-DSS gateway (JazzCash, Easypaisa, bank cards); commission & payout reporting.
- Customer management, shop analytics & reports, platform analytics.
- Admin panel (shops, plans, users, disputes, moderation, settings, audit log).
- Notifications (SMS/email/WhatsApp/push), English + Urdu (RTL).
- Android & iOS apps (POS-first for owner/staff), responsive customer web app.

**Out of scope (v1.0):**

- Manufacturing/supply-chain and raw-material management.
- Marketplaces for categories other than clothing.
- Custom domains (own domain on a shop) — possible Phase 3.
- Full accounting package; accounting-package integration is Phase 3.
- Cross-border selling and multi-currency (multi-country localization is Phase 3).
- Customer-facing mobile wallets (Phase 3).

### 1.4 Definitions and Acronyms

| Term | Definition |
| --- | --- |
| Tenant / Shop | One paying shop; all its data (products, orders, customers) is isolated from other shops. |
| Storefront | The customer-facing web page of one shop hosted under the platform domain (e.g., clothmarket.pk/s/shop-slug). |
| POS | Point of sale: the in-shop flow of creating an order, taking payment, printing a receipt. |
| SKU | Stock Keeping Unit; unique item/variant code within a shop. |
| EAN-13 / UPC-A | Manufacturer barcode standards printed on retail items. |
| Code 128 | Barcode symbology used for internal labels generated by the platform. |
| COD | Cash on delivery. |
| FBR | Federal Board of Revenue (Pakistan). Sales tax (GST/ST) rules must remain configurable. |
| CNIC | Computerized National Identity Card (Pakistan); used for KYC-lite. |
| NTN / STRN | National Tax Number / Sales Tax Registration Number; optional invoice fields. |
| MRR / ARR | Monthly / Annual Recurring Revenue. |
| GMV | Gross Merchandise Value (total value of orders). |
| Churn | A shop cancelling or letting its subscription lapse. |
| RBAC | Role-Based Access Control. |
| OTP | One-Time Password. |
| RTL | Right-to-Left text layout (Urdu). |
| Dunning | Automated retry of failed subscription payments. |
| Z-report | End-of-day cash summary for a POS shift. |
| Credit note | Document issued for returns/refunds, reversing an invoice amount. |

### 1.5 References

- FBR Sales Tax rules for Pakistan — kept configurable in the platform (rates per tax class).
- GS1 barcode specifications (EAN-13, Code 128) — for scan/label compatibility.
- PCI-DSS v4 — card data handled only via a certified gateway (tokenization).
- OWASP ASVS v4 — security baseline for web/mobile/API.
- Pakistan personal data protection guidance (PDPA-aligned practices).

### 1.6 Document Conventions

- **Requirement IDs:** `FR-<MODULE>-<NNN>` (functional), `NFR-<NNN>` (non-functional), `BR-<NNN>` (business rule), `UC-<NNN>` (use case).
- **Priority:** **Must** (release-blocking), **Should** (important, negotiable), **Could** (nice-to-have).
- **Phase:** **P1** = MVP, **P2** = Phase 2, **P3** = Phase 3. Each requirement carries priority + phase, e.g., `(Must, P1)`.
- RFC 2119 keywords SHALL / SHOULD / MAY are used with their standard meanings.
- "Shop" and "Tenant" are used interchangeably. "Platform" means ClothMarket itself.

---

## 2. Overall Description

### 2.1 Product Perspective

ClothMarket is a new, self-contained, multi-tenant SaaS system. It consists of:

| Component | Users | Form factor |
| --- | --- | --- |
| Customer web app | Customers | Responsive web (storefronts + marketplace discovery) |
| Shop web app (dashboard) | Owner / Staff | Responsive web: POS, inventory, orders, reports, settings |
| Shop mobile apps | Owner / Staff | Android & iOS: POS-first with camera barcode scanner |
| Platform admin panel | Platform Admin | Desktop web |
| Public API + webhooks | Third parties | REST (Phase 2) |

All components talk to one platform backend. The platform hosts every shop's storefront, so **shops never buy a domain**; they get a slug under the platform domain (e.g., `clothmarket.pk/s/kashmir-embroidery`).

### 2.2 Product Functions — Summary

| # | Function | Phase |
| --- | --- | --- |
| 1 | Multi-tenant subscriptions, PKR billing, plan limits | P1 |
| 2 | Auth (phone OTP), RBAC, tenant isolation | P1 |
| 3 | Shop onboarding, KYC-lite, storefront branding | P1 |
| 4 | Catalog & inventory with variants and stock | P1 |
| 5 | Barcode generation, label printing, camera scanning | P1 |
| 6 | POS sales, discounts, holds, refunds, receipts | P1 |
| 7 | Invoices with tax breakdown, sharing | P1 |
| 8 | Customer storefronts with cart and checkout | P1 |
| 9 | Cross-shop marketplace discovery | P2 |
| 10 | Orders, lifecycle, returns/refunds | P1 |
| 11 | Shipping zones, courier integrations, COD | P1 manual / P2 API |
| 12 | Payments, commission, payout reporting | P1 |
| 13 | Customer management, loyalty points | P1 / P2 |
| 14 | Shop and platform analytics | P1 |
| 15 | Admin panel, moderation, disputes, audit | P1 |
| 16 | Notifications (SMS/email/WhatsApp/push) | P1 |
| 17 | Android/iOS POS apps | P1 |
| 18 | Localization (Urdu RTL, PKR) | P1 |
| 19 | Public API & webhooks | P2 |

### 2.3 User Classes and Characteristics

| User class | Description | Skills & environment |
| --- | --- | --- |
| Platform Admin | 1–3 platform staff managing everything. | Tech-savvy, desktop web, occasional Urdu. |
| Shop Owner | Runs a clothing shop; primary paying customer. | Urdu-first, moderate smartphone literacy, phone-centric; desktop web optional. |
| Shop Staff | Cashier/helper operating POS. | Basic smartphone literacy; needs a very simple POS flow. |
| Customer | Buys from local shops online or in-store. | Mobile-first, WhatsApp-heavy, prefers COD; 4G connectivity. |
| System actors | Payment gateway, courier APIs, SMS/email/WhatsApp providers, push service, label/receipt printers, camera/scanner hardware. | — |

### 2.4 Operating Environment

- **Server:** Linux cloud infrastructure with auto-scaling; relational database, object storage (images/PDFs), full-text search index, cache, background job queue.
- **Shop devices:** Android 8.0+ and iOS 13+ phones; optional Bluetooth/USB barcode scanners; thermal label printers (e.g., 40×25 mm) and 80 mm / 58 mm receipt printers.
- **Customer devices:** last 2 major versions of Chrome, Safari, Firefox, Edge; performance budgets assume mobile 4G.
- **Connectivity:** shops may have intermittent internet. **P1 assumes connectivity** (with graceful error handling and retry); **P2 adds an offline queue for POS** so sales can continue during outages.

### 2.5 Design and Implementation Constraints

- Single launch country: Pakistan; PKR currency; Urdu (RTL) + English; phone number as primary identity.
- Tax rates are **not hardcoded**: a tax-class engine with configurable rates (e.g., 0%, 5%, 17% per category) satisfies FBR requirements and future changes.
- Tenant isolation is a hard security boundary — cross-shop data leakage is a critical-severity defect.
- No custom domains in P1/P2; platform subdomain/slug only.
- Card details are never stored or processed by the platform (gateway tokenization only).
- Receipt/invoice fields (NTN, STRN, tax breakdown) must be configurable per shop to meet FBR invoicing expectations.

### 2.6 Assumptions and Dependencies

**Assumptions**

1. The platform revenue model is a per-shop subscription plus an optional per-transaction commission, both configurable by the Platform Admin.
2. Mobile apps target shop owners/staff (POS, inventory, orders, KPIs); customers use the responsive web storefront.
3. Barcode scope is per shop: manufacturer barcodes (EAN-13/UPC-A) are scanned for lookup; self-generated labels use Code 128 with the shop's SKU.
4. The platform domain is assumed to be `clothmarket.pk` (final domain is an open question, see §11).
5. Technology stack selection is a design-phase decision; this SRS is technology-agnostic.

**Dependencies**

- Contracts with at least one PCI-DSS payment gateway supporting JazzCash/Easypaisa/bank cards.
- SMS and WhatsApp Business API provider; email provider; push notification service.
- Courier APIs (e.g., TCS, Leopard Courier, BlueEx) for Phase 2 shipping integration.
- Hosting/cloud provider; FBR rule changes require config updates, not code changes.

### 2.7 Phased Roadmap

| Phase | Contents |
| --- | --- |
| **P1 — MVP** | Tenancy & subscriptions, auth/RBAC, onboarding, catalog, barcodes, POS, orders, invoices, storefronts, payments (prepaid + COD), notifications, admin core, shop reports, Android/iOS POS apps. |
| **P2** | Cross-shop marketplace discovery, courier API integrations, loyalty points, advanced reports, public API & webhooks, offline POS queue, support tickets, store credit. |
| **P3** | AI recommendations, multi-country localization, custom domains & themes, customer wallet, automated payouts, accounting integrations. |

---

## 3. Roles and Permissions

### 3.1 Role Hierarchy

`Platform Admin` → `Shop Owner` → `Shop Staff`; `Customer` is an independent class.

### 3.2 Platform Admin — Capabilities

The Platform Admin has platform-wide access, including **access to all shops' data and all customers' data** (as required by the product owner), always under audit:

- View, search, and manage all shops: profile, subscription, settings, and full tenant data (products, orders, invoices, customers, reports) for support purposes.
- Approve new shops, suspend or reactivate shops, and delete shops (with data export/retention rules, BR-13).
- Manage plans and pricing (features, limits, commission rates) and assign/override any shop's plan or billing state.
- View and manage platform users and customers; block abusive accounts.
- Moderate marketplace content (reported products, shop listings, reviews).
- Resolve order disputes between customers and shops.
- Manage platform settings: payment gateway keys, courier keys, SMS/WhatsApp/email providers, notification templates, locales, and announcement broadcasts to all shops.
- View platform analytics (MRR, churn, GMV, commission) and the immutable audit log.

### 3.3 Shop Owner — Capabilities

Full control of their own shop only:

- Manage subscription, plan, and billing details.
- Configure shop profile, storefront branding, policies, delivery zones, tax classes, invoice numbering, receipt layout.
- Manage staff accounts (invite, permissions, deactivate).
- Full catalog and inventory management; barcode label printing.
- Operate POS; create/edit/void orders and invoices; process refunds.
- Fulfill orders (shipping, courier booking, tracking) and manage returns.
- View customers, loyalty, and all shop reports; export data.

### 3.4 Shop Staff — Capabilities (optional role)

Granted per permission by the Shop Owner; defaults: operate POS (create orders, take payment, print receipts), view products and stock. Optional grants: create/edit products, adjust stock, view/fulfill orders, process refunds. **No access:** billing/subscription, shop settings, staff management, full reports.

### 3.5 Customer — Capabilities

- Browse any shop's storefront and the marketplace; search and filter items.
- Add to cart, checkout as guest (name + phone) or registered user; choose COD or prepaid.
- Track orders by order number/phone; view order history (registered).
- Request returns (P2), write reviews (P2), earn/redeem loyalty points (P2).
- Customers never see cost prices, other customers' data, or shop dashboard features.

### 3.6 Permission Matrix

| Capability | Platform Admin | Shop Owner | Shop Staff | Customer |
| --- | --- | --- | --- | --- |
| Manage own shop settings/branding | — | Y | N | N |
| Manage subscription/billing (own shop) | Y (all) | Y | N | N |
| Manage staff & roles | — | Y | N | N |
| Manage catalog/inventory (own shop) | Y (support view) | Y | Grantable | N |
| Operate POS (own shop) | Y (support view) | Y | Y | N |
| View orders/invoices (own shop) | Y (all shops) | Y | Grantable | Own orders only |
| Process refunds | Y (disputes) | Y | Grantable | Request only |
| Access customer data | Y (all) | Own shop's customers | Grantable | Own profile only |
| Manage platform settings/plans | Y | N | N | N |
| Suspend/approve/delete shops | Y | N | N | N |
| View platform analytics/audit log | Y | N | N | N |

### 3.7 Identity and Authentication Model

One platform account can hold several roles: a person who is a Shop Owner of one shop can also be a Customer elsewhere; a Shop Staff account is scoped to one shop at a time. Role checks are always evaluated **server-side, per tenant context** (BR-02).

### 3.8 Tenant Isolation and Audit Principles

- Tenant identifiers are unguessable (UUID); no sequential shop IDs in URLs.
- Every query is scoped to the authenticated user's tenant server-side; the client never controls tenancy.
- Platform Admin support access into a tenant is an explicit action recorded in the audit log with a reason (BR-03).
- Data export and deletion on churn follow BR-13.

---

## 4. Functional Requirements

### 4.1 Subscriptions & Multi-Tenancy (FR-SUB)

**FR-SUB-001** (Must, P1): Each shop SHALL be a fully isolated tenant; no shop data is visible to another shop under any circumstance.

**FR-SUB-002** (Must, P1): The platform SHALL support a configurable plan catalog — e.g., Free Trial, Starter, Growth, Pro — where the Platform Admin defines, per plan: PKR monthly/annual price, feature limits (active products, staff seats, image storage, advanced reports, integrations), and an optional per-transaction commission rate.

**FR-SUB-003** (Must, P1): New shops SHALL receive a 14-day free trial (duration configurable by admin) with Starter-level or lower limits; the dashboard SHALL show a trial countdown and upgrade prompts.

**FR-SUB-004** (Must, P1): A Shop Owner SHALL be able to choose a plan and billing cycle (monthly/annual), pay via the payment gateway, and receive a subscription invoice (PDF, email, and in-app history).

**FR-SUB-005** (Must, P1): Upgrades SHALL apply immediately (proration is Phase 2); downgrades SHALL take effect at the end of the current billing cycle. Both SHALL send a confirmation notification.

**FR-SUB-006** (Must, P1): Failed automatic subscription payments SHALL trigger dunning retries on days 1, 3, and 5, then suspension on day 7. A suspended shop is read-only: no new POS sales or online orders; data export and billing pages remain available.

**FR-SUB-007** (Must, P1): After final suspension, a 90-day grace period (configurable) SHALL precede tenant deletion; the owner SHALL be warned by email/SMS at 30, 7, and 1 days before deletion.

**FR-SUB-008** (Must, P1): An owner SHALL be able to cancel a subscription with a reason; service continues until the period end; data is retained per BR-13 so the shop can resubscribe within the grace period.

**FR-SUB-009** (Must, P1): All plan limits SHALL be enforced server-side (e.g., maximum active products, staff seats). The UI SHALL show usage vs limit and block with an upgrade prompt when a limit is hit.

**FR-SUB-010** (Should, P1): One owner account MAY own multiple shops, with a shop switcher in the dashboard.

**FR-SUB-011** (Should, P2): Subscription discount codes and admin-issued manual invoices for enterprise deals.

**FR-SUB-012** (Could, P3): Annual prepay bonuses and referral credits.

### 4.2 Identity & Access Management (FR-AUTH)

**FR-AUTH-001** (Must, P1): Signup/login SHALL support phone number + OTP (SMS; WhatsApp fallback in P2) and email + password. One account MAY hold several roles (e.g., Shop Owner of one shop, Customer of another); role evaluation is always per tenant context.

**FR-AUTH-002** (Must, P1): OTP SHALL be 6 digits, expire in 5 minutes, allow max 3 attempts, and be rate-limited per phone/IP. Session lifetimes SHALL be configurable with defaults: customer 30 days, shop dashboard 12 hours, admin panel 8 hours.

**FR-AUTH-003** (Must, P1): Shop Owners SHALL invite staff by phone/email with a selected permission set; invitations use a link/OTP; deactivation SHALL take effect immediately.

**FR-AUTH-004** (Must, P1): Passwords SHALL be at least 8 characters and stored using a strong adaptive hash (Argon2/bcrypt); reset SHALL go through OTP verification.

**FR-AUTH-005** (Must, P1): Sensitive POS operations — price override, discounts above a threshold, refunds, invoice void — SHALL require a staff PIN re-verification (BR-10).

**FR-AUTH-006** (Must, P1): RBAC SHALL be enforced server-side for every API request; denied access attempts SHALL be logged.

**FR-AUTH-007** (Must, P1): Platform Admin accounts SHALL require two-factor authentication (TOTP).

**FR-AUTH-008** (Should, P2): Session/device management (list active sessions, revoke) and login notifications for admins and owners.

**FR-AUTH-009** (Could, P3): Biometric (fingerprint/face) unlock for the mobile apps.

### 4.3 Shop Onboarding & Storefront (FR-ONB)

**FR-ONB-001** (Must, P1): The onboarding wizard SHALL collect: owner name, phone, shop name, address (city/area), CNIC (KYC-lite), optional NTN/STRN, shop category, and a storefront slug (auto-suggested, editable, uniqueness enforced per BR-14).

**FR-ONB-002** (Must, P1): New shops SHALL start as *Pending* and move to *Approved* or *Suspended* by the Platform Admin; owners SHALL be notified of the decision. Unapproved shops MAY manage their catalog but SHALL NOT sell online (configurable).

**FR-ONB-003** (Must, P1): Each shop SHALL have a storefront at `/s/{slug}` with: logo, banner, description, opening hours, phone/WhatsApp contact, return/refund policy text, and visible delivery zones.

**FR-ONB-004** (Should, P1): Basic theming: accent color, light/dark logo variants (custom theme templates are Phase 3).

**FR-ONB-005** (Must, P1): Shop settings SHALL include: fixed PKR currency, default timezone (Asia/Karachi), default language (English/Urdu), invoice numbering pattern, tax classes, low-stock thresholds, and receipt/print templates.

**FR-ONB-006** (Should, P2): SEO fields (meta title/description) for shop and product pages.

### 4.4 Catalog & Inventory (FR-CAT)

**FR-CAT-001** (Must, P1): The platform SHALL ship a default clothing taxonomy (Men, Women, Kids, Unstitched, Footwear, Accessories, …); shops MAY extend and reorder categories.

**FR-CAT-002** (Must, P1): Product fields SHALL include: name, description, optional brand, category, up to 8 images, cost price, sale price, compare-at (discount) price, tax class, and status (Draft / Active / Archived).

**FR-CAT-003** (Must, P1): Products SHALL support up to 2 variant dimensions (e.g., size, color) with a matrix editor; each variant SHALL have its own SKU (auto-generated from a configurable pattern or manual), barcode, optional price override, and stock count.

**FR-CAT-004** (Must, P1): Every stock change SHALL be recorded in an immutable per-variant ledger (in, out, adjustment, sale, return) with reason, note, staff, and timestamp.

**FR-CAT-005** (Must, P1): Low-stock thresholds per product/variant SHALL trigger dashboard alerts and notifications (BR-08).

**FR-CAT-006** (Must, P1): Products SHALL be searchable by name, SKU, and barcode, with filters for category, status, and low stock, and bulk actions (activate/archive/delete).

**FR-CAT-007** (Should, P1): CSV import/export of products with a downloadable template and a per-row error report.

**FR-CAT-008** (Should, P2): Duplicate product, bulk price updates (percent/amount), and product bundles.

**FR-CAT-009** (Should, P2): Simplified supplier purchase orders with a stock-receive flow that books stock in.

### 4.5 Barcode System (FR-BAR)

**FR-BAR-001** (Must, P1): Camera scanning (mobile apps) or a hardware scanner SHALL read EAN-13, UPC-A, and Code 128 codes; an exact match in the shop's inventory SHALL add the item to the POS cart or open the product page.

**FR-BAR-002** (Must, P1): An unknown scanned code SHALL offer "create product" pre-filled with the code (requires a POS permission).

**FR-BAR-003** (Must, P1): Label generation SHALL produce Code 128 labels encoding the shop SKU with human-readable name and optional PKR price; labels print singly or in batch (N copies) to a thermal label printer or as an A4-sheet PDF.

**FR-BAR-004** (Must, P1): An external manufacturer barcode (EAN-13/UPC-A) MAY be attached to a product for scan lookup. Uniqueness of internal SKU barcodes is enforced per shop only (BR-07); the same manufacturer code MAY exist in other shops.

**FR-BAR-005** (Must, P1): Label templates SHALL offer sizes (e.g., 40×25 mm, 30×20 mm) and field selection (name, PKR price, SKU, barcode) with a preview before printing.

**FR-BAR-006** (Should, P1): Bulk label printing for a stock batch; for an entire category in P2.

**FR-BAR-007** (Should, P2): Stocktake flow: scan shelf items to build a count sheet, compare against system stock, and apply adjustments.

### 4.6 Point of Sale (FR-POS)

**FR-POS-001** (Must, P1): A new sale SHALL support adding items by scan, SKU, or search; quantity; price; optional customer attachment by phone (existing customer or quick-create); the cart persists per device session.

**FR-POS-002** (Must, P1): Discounts SHALL be percent or flat per item or per whole order; manual discounts above a configurable threshold require staff PIN (BR-10).

**FR-POS-003** (Must, P1): Payment methods SHALL include cash (with change calculation), card via the gateway, JazzCash/Easypaisa, and split payments across methods; the outstanding amount MUST be zero to complete the sale.

**FR-POS-004** (Must, P1): Carts SHALL support hold & resume, multiple open carts per device, and automatic expiry after 24 hours.

**FR-POS-005** (Must, P1): Completing a sale SHALL atomically deduct stock (BR-05), generate the invoice (BR-09), and print the thermal receipt or share it via WhatsApp/SMS.

**FR-POS-006** (Must, P1): Returns/exchanges SHALL reference the original invoice, select returned items and refund method (cash / original method / store credit in P2), restore stock, and issue a credit note — all logged.

**FR-POS-007** (Must, P1): End-of-day Z-report per staff shift: cash summary, sales count, refunds, and payment-mix breakdown; printable.

**FR-POS-008** (Should, P1): Quick-key grid for hot products and per-staff cart visibility toggles.

**FR-POS-009** (Should, P2): Offline queue: sales cached locally during connectivity loss and synced later with conflict detection (BR-15).

**FR-POS-010** (Could, P3): Loyalty redemption at POS and gift cards.

### 4.7 Invoices & Receipts (FR-INV)

**FR-INV-001** (Must, P1): An invoice SHALL contain: shop name/address/NTN/STRN (if configured), per-shop invoice number (configurable prefix + sequence, BR-09), date/time, staff name, customer name/phone/address, line items (name, SKU, qty, unit price, discount, tax), tax breakdown by tax class, total, amount paid, payment methods, and any balance due.

**FR-INV-002** (Must, P1): Invoices SHALL export as PDF or thermal receipt format and SHALL be shareable from the order screen via WhatsApp link, SMS, or email.

**FR-INV-003** (Must, P1): Credit notes SHALL be generated on returns/refunds, reference the original invoice, carry negative lines, and use their own sequence (e.g., CN-xxxx).

**FR-INV-004** (Must, P1): Invoice history SHALL offer filters (date range, customer, staff, payment method), reprinting, and voiding (permission + PIN, audited).

**FR-INV-005** (Should, P1): A QR code on each invoice linking to a customer-facing order view.

**FR-INV-006** (Should, P2): An Urdu invoice/receipt template option.
### 4.8 Customer Storefront (FR-STF)

**FR-STF-001** (Must, P1): Each storefront SHALL have: a home page with featured items, category listing pages, a product detail page (images, variant picker, price, stock, description, shop policies), and a shop info section.

**FR-STF-002** (Must, P1): Storefront search SHALL support filters (category, size, color, price range, in-stock only) and sorting (newest, price low/high).

**FR-STF-003** (Must, P1): A per-shop cart SHALL support variant/quantity edits and persist locally for guests and server-side for registered users.

**FR-STF-004** (Must, P1): Checkout SHALL support guests (name, phone, delivery address) and registered users; the customer selects a delivery zone (shipping charge computed), chooses COD or prepaid gateway payment, and receives an order confirmation with the order number.

**FR-STF-005** (Must, P1, as-built): Order tracking SHALL be available by order number + phone, PLUS an unguessable public token link (`/track?t=<token>`) carried in the order confirmation (SMS + in-app) — status timeline with localized labels (incl. `refunded`), courier tracking number once shipped.

**FR-STF-006** (As-built additions): Marketplace discovery (`/marketplace/shops` + `/marketplace/search` with city + price-cap filters), the no-JS SSR directory contract, the checkout-recovery module (idempotency-key reuse on ambiguous failures), OTP-gated loyalty redemption at checkout, token-scoped return requests (`/returns/by-token`), dispute filing + status, and the enforced CSP (script-src-attr 'none').

**FR-STF-006** (Must, P1): Registered customers SHALL have order history, saved addresses, and a profile (name, phone, email).

**FR-STF-007** (Should, P2): Product reviews and ratings (platform-moderated) and a wishlist.

**FR-STF-008** (Should, P2): Manually curated related products and "notify me when back in stock".

### 4.9 Marketplace Discovery (FR-MKT)

**FR-MKT-001** (Must, P2): The platform home page SHALL provide cross-shop search of shops and products, category browsing, and city/area filtering; results default to the customer's city ("local first").

**FR-MKT-002** (Must, P2): A shop directory SHALL list shops with logo, rating, city, and categories, linking to each shop's storefront.

**FR-MKT-003** (Must, P2): Search results SHALL show item cards (photo, PKR price, shop name, city); clicking an item opens it on the source shop's storefront, keeping the cart per shop.

**FR-MKT-004** (Must, P2): The cart SHALL remain per shop (multi-shop combined view, but checkout is per shop; an order never spans shops).

**FR-MKT-005** (Must, P2): Only approved, active shops and active products SHALL appear in the marketplace; suspended shops disappear immediately.

**FR-MKT-006** (Should, P2): Optional geo-location to rank nearby shops, and a "delivers to your area" filter driven by shop delivery zones.

**FR-MKT-007** (Could, P3): Personalized recommendations and trending items.

### 4.10 Orders & Lifecycle (FR-ORD)

**FR-ORD-001** (Must, P1): An order SHALL record: number, source (POS/storefront/marketplace), date, line items, discounts, taxes, shipping, customer, payment status, fulfillment status, and a full timeline.

**FR-ORD-002** (Must, P1): The status model SHALL be: Pending → Confirmed → Processing/Ready → Shipped/Out for Delivery → Delivered; plus Cancelled and Returned/Refunded. Only permitted roles may move between statuses (BR-11).

**FR-ORD-003** (Must, P1): Stock handling SHALL be: prepaid online orders reserve stock at payment success and deduct at shipment; COD orders reserve at placement (reservation expires after a configurable window, default 48 h); POS sales deduct at completion (BR-05).

**FR-ORD-004** (Must, P1): Cancellation SHALL be: customer-initiated before shipment per shop policy; shop-initiated any time before delivery with a required reason. Cancelled COD orders incur no charge; cancelled prepaid orders trigger an automatic refund (BR-12).

**FR-ORD-005** (Must, P1): Every status change SHALL be logged (who, when, from, to); customers see the public subset of the timeline.

**FR-ORD-006** (Must, P1): Order lists SHALL filter by status, date, payment method, and source, and search by order number, customer phone, or item SKU.

**FR-ORD-007** (Must, P1): Partial fulfillment and partial refunds SHALL be supported with per-line-item status tracking.

**FR-ORD-008** (Should, P2): Customer return requests within the shop's policy window: customer requests → shop approves/rejects → optional courier reverse pickup → refund on receipt.

**FR-ORD-009** (Should, P2): Bulk status updates (e.g., mark multiple orders as shipped).

### 4.11 Shipping & Fulfillment (FR-SHP)

**FR-SHP-001** (Must, P1): Each shop SHALL define delivery zones (city/area) with per-zone charges, a free-delivery threshold, delivery time estimates, and a store-pickup option.

**FR-SHP-002** (Must, P1): The fulfillment screen SHALL let the shop pick a courier or self-delivery, enter a tracking number manually, print a pack list, and mark the order shipped (customer notified).

**FR-SHP-003** (Must, P1): COD reconciliation SHALL record per-order COD amounts at delivery, mark orders delivered/undelivered with reasons, and feed commission computation on delivered orders only (BR-16).

**FR-SHP-004** (Must, P1): Ready-for-pickup orders SHALL use a pickup OTP/code verified at handover.

**FR-SHP-005** (Must, P2): Courier API integration (e.g., TCS, Leopard Courier, BlueEx — configurable providers) SHALL support booking creation, label printing, tracking fetch, and reverse pickup for returns, with manual tracking entry as fallback.

**FR-SHP-006** (Should, P2): Courier tracking webhooks SHALL update order status and notify the customer automatically.

**FR-SHP-007** (Should, P2): Return pickup scheduling and QR return labels.

**FR-SHP-008** (Could, P3): A delivery-rider app for shops that self-deliver.

### 4.12 Payments & Payouts (FR-PAY)

**FR-PAY-001** (Deferred → not implemented): Gateway payments (JazzCash, Easypaisa, cards) remain DEFERRED. As-built: the money path is COD + cash only — `cod-delivered` collection with manager-PIN elevation, POS cash charge, and prepaid-vs-COD order flags; the COD commission basis is the COLLECTED amount (under-collection does not attract commission), and refunds reverse commission proportionally via `commission_reversals`.

**FR-PAY-002** (As-built, partial): Payment status tracking (pending/paid/failed/refunded) with webhook reconciliation is implemented for the ORDER money path; the `paid-cancel` and refund transitions are PIN-elevated (money-path gate). Gateway webhooks remain deferred with FR-PAY-001.

**FR-PAY-003** (Must, P1): Refunds SHALL be full or partial: via gateway for prepaid payments, or cash/credit for POS returns; store credit is Phase 2 (BR-12).

**FR-PAY-004** (Must, P1): Commission SHALL be configurable per plan (percentage, fixed cap, or zero) and computed on delivered online orders (and POS sales per platform settings); each order SHALL display its commission in the shop dashboard.

**FR-PAY-005** (Must, P1): A monthly payout statement per shop SHALL summarize commissions and dues and export as PDF/CSV; payouts are executed manually by the admin (automation is Phase 3).

**FR-PAY-006** (Should, P1): A reconciliation report comparing gateway settlements with platform records, flagging mismatches.

**FR-PAY-007** (Should, P2): A shop wallet ledger for commissions, dues, and store credit; customer store credit and loyalty vouchers.

**FR-PAY-008** (Could, P3): Automated bank payouts and JazzCash auto-debit for subscriptions.

### 4.13 Customer Management (FR-CRM)

**FR-CRM-001** (Must, P1): Each shop SHALL have a customer list: name, phone, email, city, total orders, total spent, last order date — deduplicated by phone.

**FR-CRM-002** (Must, P1): Customer details SHALL show contacts, addresses, order history, invoices, and internal notes; duplicate profiles SHALL be mergeable.

**FR-CRM-003** (Should, P1): POS SHALL quick-add a customer by phone number, linking the sale to their history.

**FR-CRM-004** (Should, P2): Customer CSV import and WhatsApp/SMS broadcasts to a segment (consent-gated, BR-17).

**FR-CRM-005** (Should, P2): Loyalty points: earn on paid orders, redeem at checkout/POS, configurable earn/redeem rates and expiry.

**FR-CRM-006** (Could, P3): RFM segmentation and automated campaigns.

### 4.14 Analytics & Reports (FR-RPT)

**FR-RPT-001** (Must, P1): The shop dashboard SHALL show KPIs for today/week/month: sales, order count, average order value, top products, low-stock count, payment mix — with a date-range selector.

**FR-RPT-002** (Must, P1): Reports (filterable, CSV/PDF export) SHALL include: sales report, product performance, inventory valuation, stock movement, tax summary per tax class (FBR filing support), customer report, and refunds report.

**FR-RPT-003** (Must, P1): Platform admin analytics SHALL include: MRR/ARR, active shops, trial conversions, churn, GMV, commission earned, payouts due, and plan distribution — charts plus export.

**FR-RPT-004** (Should, P2): Scheduled report emails (daily/weekly) to owners and admins.

**FR-RPT-005** (Could, P3): Advanced analytics (cohorts, demand forecasting).
### 4.15 Admin Panel (FR-ADM)

**FR-ADM-001** (Must, P1): Shop management: list, search, and filter all shops by status and plan; the admin SHALL be able to open any shop's workspace in a support view (products, orders, invoices, customers, reports, settings). Every such access SHALL be logged with a reason (BR-03).

**FR-ADM-002** (Must, P1): Shop lifecycle actions: approve, suspend, reactivate, and delete (per BR-13). Suspension SHALL show a banner in the shop dashboard and hide the shop from the marketplace immediately.

**FR-ADM-003** (Must, P1): Plan & subscription management: change any shop's plan or cycle, waive a payment, issue billing credit, and view billing history.

**FR-ADM-004** (Must, P1): User management: search all platform users, view roles, reset passwords, block/unblock accounts, and view customer profiles for support.

**FR-ADM-005** (Must, P1): Dispute management: a queue of order disputes with case history, chat/log view, and resolution actions (refund, cancel, rule in favor of a party); resolutions SHALL be logged.

**FR-ADM-006** (Must, P1): Content moderation: a queue of reported products, shops, and (P2) reviews, with approve/remove/ban actions.

**FR-ADM-007** (Must, P1): Platform settings: plan definitions (features, limits, commission), payment/courier/notification provider credentials (stored encrypted), locale and tax defaults, trial/grace/dunning parameters, and an announcement composer for broadcasting to all shops.

**FR-ADM-008** (Must, P1): Audit log: searchable, immutable, exportable; minimum event set: logins, role/permission changes, admin support access (with reason), plan changes, refunds, deletions, and settings changes (BR-03).

**FR-ADM-009** (Should, P1): Operational dashboards: system health (job queue depth, gateway status), growth KPIs, and error rates.

**FR-ADM-010** (Should, P2): Support tickets with per-shop threads, statuses, and assignment.

**FR-ADM-011** (Could, P3): A mobile companion app for admins.

### 4.16 Notifications (FR-NTF)

**FR-NTF-001** (Must, P1): Notification channels SHALL include email, SMS, WhatsApp (Business API), in-app, and push (mobile apps); providers are configurable in the admin panel.

**FR-NTF-002** (Must, P1): The trigger catalogue SHALL cover (bilingual EN/UR templates, configurable): OTP; order placed, confirmed, shipped, delivered, cancelled, refunded; return updates; low stock; subscription due, payment failed, suspended, cancelled; invoice ready; shop approved/suspended; admin announcements; staff invitations.

**FR-NTF-003** (Must, P1): Templates SHALL support placeholders (shop name, order number, PKR amounts) and every send SHALL be logged with channel, recipient, template, and delivery status.

**FR-NTF-004** (Should, P1): Customer notification preferences: opt-in per channel and type; marketing consent kept separate (BR-17).

**FR-NTF-005** (Should, P2): An in-app notification inbox in the shop dashboard and admin panel.

**FR-NTF-006** (Could, P3): Rich push notifications with order deep links.

### 4.17 Mobile Applications (FR-APP)

**FR-APP-001** (Must, P1): Android and iOS apps SHALL provide login, a shop switcher, and the same RBAC as the web dashboard.

**FR-APP-002** (Must, P1): POS mode SHALL include fast camera barcode scanning (with torch), cart, checkout, payment capture, receipt sharing, Bluetooth receipt printing, and PIN-gated sensitive operations.

**FR-APP-003** (Must, P1): Inventory mode SHALL include product list/search, add/edit with camera photos, stock adjustments, and label printing (printer or PDF).

**FR-APP-004** (Must, P1): Orders mode SHALL include list/filter, fulfillment actions, manual tracking entry, and COD delivered marking.

**FR-APP-005** (Must, P1): A dashboard with KPIs, low-stock alerts, and push notifications.

**FR-APP-006** (Should, P1): Apps SHALL run on Android 8.0+ and iOS 13+ with a tablet layout for POS.

**FR-APP-007** (Should, P2): Offline queue mode (BR-15) and biometric unlock.

**FR-APP-008** (Could, P3 → SCOPED): A customer shopping app. As-built: the customer storefront is WEB-ONLY (`apps/web-storefront`); the mobile apps are the staff/POS console and the shop dashboard. A native Flutter customer storefront is now SCOPED (zero backend work — the public API is client-agnostic): architecture, API mapping, flows, phases and risks in `docs/CustomerMobileStorefront-Scope.md` (P0 foundation → P1 purchase path → P2 account → P3 hardening incl. FCM + deep links → P4 parity).

### 4.18 Localization (FR-LOC)

**FR-LOC-001** (Must, P1): UI languages SHALL be English and Urdu, with full RTL layout support for Urdu across web, mobile, and admin.

**FR-LOC-002** (Must, P1): Formatting SHALL use PKR (`Rs 12,345.50`), locale-appropriate dates, and Asia/Karachi as the default timezone (per-shop override allowed).

**FR-LOC-003** (Must, P1): All customer-facing strings SHALL be externalized; no hardcoded UI text.

**FR-LOC-004** (Should, P2): Bilingual content fields (EN/UR) for product names and descriptions.

**FR-LOC-005** (Could, P3): Additional regional languages.

### 4.19 Integrations & APIs (FR-API)

**FR-API-001** (Must, P2): A versioned public REST API with per-shop API keys SHALL expose products, variants, stock, and orders, plus webhook subscriptions.

**FR-API-002** (Must, P2, as-built): Webhooks for order events (created, shipped, delivered, refunded) SHALL be signed (HMAC t=/v1=) and retried with exponential backoff via the outbox; the SSE-free enqueue propagates transaction errors; delivery sockets are DNS-pinned (SSRF hardening).

**FR-API-006** (As-built): Platform lanes — least-privilege DB role (clothmarket_app), SECURITY DEFINER functions for plan writes (`platform_upsert_plan`), platform-admin JWTs keyed on `is_platform_admin` (the tenant `admin` role enum was removed), scoped read-only support-session tokens, privileged refresh tokens (7-day TTL), per-phone OTP daily budgets, and the release pipeline (tag-gated CI battery, localhost bundle gates, SBOM incl. the Dart dependency graph, signed APK artifacts).

**FR-API-003** (Should, P2): Third-party apps SHALL use OAuth2 with scoped, per-key permissions and documented rate limits.

**FR-API-004** (Should, P2): Bulk export endpoints (CSV/JSON) for products and orders to feed ERPs.

**FR-API-005** (Could, P3): A partner plugin registry (couriers, accounting).

---

## 5. External Interface Requirements

### 5.1 User Interfaces

- Web UIs SHALL be responsive: a desktop-friendly shop dashboard, a mobile-first customer storefront, and a desktop admin panel — all from one design system with an Urdu RTL variant.
- The POS UI SHALL be optimized for one-handed phone use: large touch targets, scan-first flow, and glare-resistant receipt screens.

### 5.2 Hardware Interfaces

- **Camera scanning:** SHALL read EAN-13/UPC-A/Code 128 with ≥ 98% first-attempt success at 15–40 cm on typical 8 MP+ phone cameras; torch support required.
- **Scanners:** USB/Bluetooth barcode scanners SHALL work as standard keyboard-wedge (HID) input.
- **Printers:** thermal label printers (ESC/POS or ZPL) for 40×25 mm and 30×20 mm labels; 80 mm / 58 mm receipt printers; A4-sheet PDF fallback.

### 5.3 Software Interfaces

- **Payment gateway:** hosted checkout/redirect plus server-side webhooks and a refund API.
- **Messaging:** SMS provider API, WhatsApp Business API, email provider (SMTP/API), push services (FCM/APNs).
- **Couriers (P2):** booking, label, tracking, and reverse-pickup APIs.
- **Storage/CDN:** object storage for product images and invoice PDFs behind a CDN.

### 5.4 Communication Interfaces

- All client–server traffic SHALL use HTTPS/JSON with a versioned REST API.
- Webhooks (P2) SHALL use HMAC signatures, retries with backoff, and idempotency keys on payment and refund endpoints.

---

## 6. Non-Functional Requirements

### 6.1 Performance

**NFR-001**: Barcode scan → item-in-cart SHALL complete in < 1 s (p95) on mid-range phones.
**NFR-002**: Storefront Largest Contentful Paint SHALL be < 2.5 s on 4G; API responses SHALL be < 300 ms (p95), excluding payment and print endpoints.
**NFR-003**: Product search SHALL return in < 1 s (p95).
**NFR-004**: Reports SHALL generate in < 10 s; large exports SHALL stream.
**NFR-005**: The system SHALL sustain 100 concurrent POS sessions per shop at peak and 10,000 concurrent customer sessions platform-wide at launch.

### 6.2 Scalability & Capacity

**NFR-006**: The architecture SHALL scale horizontally (stateless API tier, background job queue, cache layer, read replicas).
**NFR-007**: Launch capacity SHALL be 1,000 shops, 500,000 products, and 5M orders/year, extensible 10× without architectural redesign.
**NFR-008**: Per-tenant quotas (rate limits, image storage) SHALL isolate noisy neighbors.
**NFR-009**: Bulk operations (10k-row CSV import, 500-label batches) SHALL run in the background queue with progress reporting.

### 6.3 Availability & Reliability

**NFR-010**: Monthly availability SHALL be ≥ 99.5% excluding announced maintenance windows.
**NFR-011**: Backup policy: RPO ≤ 1 hour, RTO ≤ 4 hours; daily backups retained 30 days; quarterly restore drills.
**NFR-012**: The system SHALL degrade gracefully: POS keeps the local cart during API outages; payment webhooks queue with retries.
**NFR-013**: Order and payment processing SHALL be idempotent — retries never create duplicate orders or double charges.

### 6.4 Security

**NFR-014**: Web, mobile, and API SHALL meet OWASP ASVS Level 2; an annual penetration test SHALL be performed; tenant-isolation tests SHALL run in CI.
**NFR-015**: All traffic SHALL use TLS 1.2+; HSTS on web; certificate pinning on mobile (Should).
**NFR-016**: PII at rest SHALL be AES-256 encrypted with keys in a KMS; card data SHALL never be stored (gateway tokenization only, FR-PAY-001).
**NFR-017**: The platform SHALL defend against: brute force (lockout/rate limits), XSS (CSP + escaping), SQL injection (parameterized queries), CSRF, and SSRF (validated webhook/import targets).
**NFR-018**: Admin 2FA and staff PIN re-verification SHALL be enforced (FR-AUTH-005, FR-AUTH-007); sessions SHALL expire and rotate on privilege changes.
**NFR-019**: The audit log SHALL be append-only, retained 2 years, and exportable (BR-03).
**NFR-020**: Secrets SHALL live in a KMS/vault, be rotated, and production access SHALL be restricted and logged.
**NFR-021**: Dependency and container scanning SHALL run in CI; critical security patches SHALL be applied within 7 days.

### 6.5 Privacy & Compliance

**NFR-022**: Data practices SHALL be PDPA-aligned: published privacy policy, explicit marketing consent (BR-17), and user data access/export/deletion requests honored within 30 days.
**NFR-023**: Hosting SHALL prefer Pakistan-region infrastructure; cross-border transfer of customer PII SHALL be disclosed (see §11).
**NFR-024**: Retention SHALL follow the data classes in §7.3 and BR-13.
**NFR-025**: Data minimization: CNIC SHALL be stored encrypted and masked in UI.

### 6.6 Usability & Accessibility

**NFR-026**: A new shop staff member SHALL complete a cash sale in ≤ 30 seconds with no training; usability testing SHALL show ≥ 95% task success.
**NFR-027**: The customer storefront SHALL meet WCAG 2.1 AA; Urdu RTL rendering SHALL be correct in all flows.
**NFR-028**: Layouts SHALL work from 320 px to 1920 px widths; errors SHALL show plain-language Urdu/English messages with recovery actions.

### 6.7 Maintainability & Observability

**NFR-029**: The backend SHALL be API-first with a modular structure; automated test coverage SHALL be ≥ 80% on core flows (POS, orders, billing).
**NFR-030**: CI/CD SHALL include a staging environment, feature flags for admin-gated features, and reversible database migrations.
**NFR-031**: Structured logging, tracing, and metrics SHALL be in place with alerting on error rates, latency, and queue depth.
**NFR-032**: Deployments SHALL be zero-downtime rolling updates; migrations backward compatible.

### 6.8 Offline Behavior (Phase 2)

**NFR-033**: The POS offline queue SHALL hold up to 200 queued sales per device, survive app restarts without data loss, and reconcile conflicts per BR-15.

---

## 7. Data Requirements

### 7.1 Entity Overview

| Entity | Key fields | Notes |
| --- | --- | --- |
| Tenant/Shop | id (UUID), slug, name, status, plan_id, settings (JSON), tax_classes, invoice_prefix, deleted_at | One row per shop. |
| Plan | id, name, monthly_price_pkr, yearly_price_pkr, limits (JSON), commission config, active | Admin-managed. |
| Subscription | tenant_id, plan_id, cycle, status, current_period_end, payment_ref | History rows kept. |
| User | id, phone (unique), email, name, password_hash, status, locale | One identity across roles. |
| RoleAssignment | user_id, tenant_id, role (owner/staff/admin), permissions (JSON) | Per-tenant context (BR-02). |
| Customer | tenant_id, user_id (nullable), name, phone, addresses (JSON), notes, totals | Guest checkouts create customer rows. |
| Product | tenant_id, name, description, brand, category, images, tax_class, status | — |
| Variant | product_id, sku, barcode, size, color, price, compare_at_price, stock, low_stock_threshold | SKU unique per tenant (BR-06). |
| Barcode | tenant_id, code, type (EAN13/UPCA/Code128), variant_id | Per-tenant uniqueness rules (BR-07). |
| StockMovement | variant_id, delta, reason, ref_type/ref_id, staff_id, created_at | Append-only ledger. |
| Order | tenant_id, number, source, customer_id, subtotal, discounts, tax, shipping, total, payment_status, fulfillment_status, timeline (JSON), delivery_zone, address, cod_flag | — |
| OrderItem | order_id, variant snapshot (name/sku/price), qty, discounts, tax, status | Snapshot decouples from later edits. |
| Invoice | tenant_id, order_id, number, type (sale/credit/subscription), total, tax_breakdown, pdf_url | Sequence per tenant (BR-09). |
| Payment | invoice_id/order_id, method, gateway_ref, amount, status, captured_at, refunds (JSON) | Idempotency-keyed. |
| Shipment | order_id, courier, tracking_no, label_url, status, delivered_at, cod_amount | One or more per order. |
| Notification | recipient, channel, template, status, payload, sent_at | Delivery log. |
| AuditLog | actor, tenant_id, action, resource, before/after, ip, reason | Append-only (BR-03). |
| Review (P2) | tenant_id, customer_id, product_id, rating, text, status | Moderated. |

### 7.2 Data Integrity & Consistency

- Unique constraints SHALL include: `user.phone`, `tenant.slug` (BR-14), `(tenant_id, sku)`, `(tenant_id, invoice_number)`.
- Stock changes, payment state, and order state SHALL update in one transaction per operation; the stock ledger is append-only.
- Monetary values SHALL be stored as integer paisa or `decimal(14,2)` — never floating point.
- All timestamps SHALL be stored in UTC and displayed in the shop's timezone.

### 7.3 Data Retention & Export

- Every shop SHALL be able to export its full data (products, orders, invoices, customers) as JSON/CSV at any time, self-service; deletion follows BR-13.
- Audit logs: 2 years. Notification delivery logs: 12 months. Deleted tenants: data purged or anonymized after the grace period per BR-13.

---

## 8. Business Rules

**BR-01 — Tenant scoping:** Every request SHALL resolve to exactly one tenant context server-side. Unauthenticated requests see only public storefront/marketplace data.

**BR-02 — Server-side RBAC:** Role and permission checks are evaluated server-side for every request; staff roles are scoped to their own shop only.

**BR-03 — Admin access audit:** Any Platform Admin access into a tenant's data is an explicit action recorded in the append-only audit log with actor, reason, and timestamp; the log is retained 2 years.

**BR-04 — Payment finality:** A POS sale completes only when the amount paid is ≥ the total; an online order activates only on gateway confirmation or an authorized manual mark-paid.

**BR-05 — Stock lifecycle:** Stock is reserved at payment success (prepaid) or order placement (COD), deducted at shipment, and restored on cancellation/return. Negative stock requires permission + PIN and is audited.

**BR-06 — SKU uniqueness:** SKUs are unique per shop, case-insensitive.

**BR-07 — Barcode uniqueness:** Internal Code 128 codes are unique per shop; external EAN-13/UPC-A codes may repeat across shops but map to at most one active product per code per shop.

**BR-08 — Low stock:** Alert when stock ≤ threshold; re-alert only after the variant is restocked above the threshold.

**BR-09 — Invoice numbering:** Per-shop prefix + zero-padded sequence. Issued invoices consume a sequence number permanently; voids retain the number with a reason; a sequence number is never reused.

**BR-10 — PIN-gated operations:** Price override, above-threshold discounts, refunds, invoice voids, and negative stock require staff PIN re-verification; every such action is audited.

**BR-11 — Order status transitions:** Legal transitions and actors: Pending→Confirmed (shop), Confirmed→Processing/Ready (shop), Processing/Ready→Shipped/Out for Delivery (shop), →Delivered (shop/courier), Pending/Confirmed→Cancelled (customer before shipment; shop before delivery), →Returned (shop). All other moves are rejected.

**BR-12 — Refund rules:** Prepaid refunds go via the gateway within 7 days; COD returns are refunded in cash or store credit; partial refunds are allowed once per line; refunds require the owner or granted staff + PIN.

**BR-13 — Churn & deletion:** Failed payment → dunning retries on days 1/3/5 → suspension on day 7 (read-only) → 90-day grace with export available → deletion. Anonymized aggregate statistics may be retained platform-side.

**BR-14 — Slug rules:** Lowercase a–z, 0–9, hyphens only; 3–30 characters; unique platform-wide; reserved words blocked; changes only by Platform Admin.

**BR-15 — Offline sync (P2):** The device is the source of truth for queued sales; replay happens in creation order; stock conflicts surface as warnings and never silently overwrite; client-generated UUIDs prevent duplicate order numbers.

**BR-16 — Commission:** Computed on delivered online orders (POS sales per platform configuration); refunds reduce commission; monthly statements lock and are immutable.

**BR-17 — Consent:** Marketing requires explicit per-channel opt-in; transactional order updates need no consent; unsubscribes are honored within 24 hours.

**BR-18 — Webhooks:** HMAC-signed; retried 8 times with exponential backoff; an endpoint is disabled after 20 consecutive failures with an owner notification.

---

## 9. Use Cases

### UC-01 — Shop onboarding & first sale
**Actors:** Shop Owner, Platform Admin, system. **Preconditions:** owner has a phone number.
**Main flow:** 1) Owner signs up via OTP. 2) Onboarding wizard collects shop info, address, CNIC, and storefront slug. 3) Platform Admin approves the shop. 4) Owner activates the 14-day trial. 5) Owner creates a product with size/color variants. 6) Owner generates and prints Code 128 labels. 7) Staff scans a label at POS, completes a cash sale. 8) Invoice is generated, receipt printed, stock deducted.
**Alternates:** slug already taken → suggestions offered; approval rejected → reason shown, owner edits and resubmits.
**Postconditions:** shop is operational; first invoice and stock movements recorded.

### UC-02 — Scan & sell at POS
**Actors:** Shop Staff. **Preconditions:** products exist in the catalog.
**Main flow:** 1) Staff opens POS. 2) Scans a manufacturer EAN-13 on a garment. 3) Item auto-adds to the cart (unknown code → create-product prompt pre-filled). 4) Customer attached by phone. 5) Discount within threshold applied. 6) Split payment (cash + card). 7) Sale completes; receipt prints and is shared via WhatsApp.
**Alternates:** discount above threshold → PIN required; insufficient stock → blocked with a message.
**Postconditions:** stock ledger, payment, and invoice records are consistent.

### UC-03 — Customer COD order & delivery
**Actors:** Customer (guest), Shop Owner, courier. **Preconditions:** shop is approved and has delivery zones.
**Main flow:** 1) Customer browses the storefront /s/slug. 2) Adds items to cart. 3) Checks out with name/phone/address, zone charge, COD. 4) Order is Pending; stock reserved. 5) Shop confirms and packs. 6) Shop books a courier (manual tracking in P1; API in P2) and marks Shipped; customer notified. 7) Courier delivers; customer pays. 8) Shop marks Delivered; COD reconciled; commission computed (BR-16).
**Alternates:** customer cancels before shipment → reservation released; courier returns undelivered → stock restored per shop policy.
**Postconditions:** delivered order with commission recorded.

### UC-04 — Prepaid order & automatic refund
**Actors:** Customer, Shop Owner, payment gateway. **Preconditions:** gateway configured.
**Main flow:** 1) Customer pays via JazzCash/Easypaisa/card at checkout. 2) Gateway confirms via webhook. 3) Order Confirmed; stock reserved. 4) Shop cannot fulfill; cancels with reason. 5) Automatic gateway refund within 7 days (BR-12). 6) Customer notified.
**Alternates:** webhook failure → retries then admin reconciliation flag.
**Postconditions:** payment refunded; stock restored; audit trail complete.

### UC-05 — Subscription lifecycle
**Actors:** Shop Owner, system, Platform Admin. **Preconditions:** trial active.
**Main flow:** 1) Trial ends. 2) Owner selects Growth plan, pays monthly via gateway. 3) Subscription active; limits raised. 4) Renewal fails → dunning days 1/3/5 → suspension day 7 (read-only). 5) Owner updates payment method and pays → shop reactivates automatically; or grace lapses → deletion after warnings (BR-13).
**Alternates:** admin waives a payment or issues credit; owner cancels → service continues to period end.
**Postconditions:** billing state consistent; all events audited.

### UC-06 — Admin support & dispute resolution
**Actors:** Platform Admin. **Preconditions:** dispute or support request exists.
**Main flow:** 1) Customer raises a dispute. 2) Admin opens the shop workspace in support view (reason logged, BR-03). 3) Admin reviews order, timeline, and payments. 4) Admin resolves: refund, cancel, or rule in favor of the shop. 5) Both parties notified; resolution logged.
**Alternates:** abusive shop → suspended (marketplace hidden, dashboard banner shown).
**Postconditions:** dispute closed with a complete audit trail.

### UC-07 — Marketplace discovery (P2)
**Actors:** Customer. **Preconditions:** multiple approved shops with active products.
**Main flow:** 1) Customer searches on the platform home ("kameez size M Lahore"). 2) Results span shops, local-first. 3) Customer opens an item on its source storefront. 4) Adds items from two different shops (separate carts). 5) Checks out per shop → two independent orders.
**Postconditions:** each order scoped to its own shop.

### UC-08 — Offline POS sale (P2)
**Actors:** Shop Staff. **Preconditions:** offline mode enabled.
**Main flow:** 1) Connectivity lost. 2) Staff completes sales against local cache. 3) Queue holds up to 200 sales. 4) Connectivity returns → replay in order; stock conflicts surface as warnings. 5) Shop resolves warnings.
**Alternates:** device storage full → sale blocked with a message.
**Postconditions:** server state matches device; no duplicate invoices (BR-15).

---

## 10. Acceptance Criteria & Roadmap

### 10.1 Phase 1 (MVP) release criteria

- [ ] A shop can onboard, get approved, activate the trial, and subscribe with a PKR gateway payment.
- [ ] Products with variants can be created; Code 128 labels generated and printed; camera scan adds the correct variant to the cart in < 1 s.
- [ ] A complete POS sale (scan → pay → receipt → invoice share) works end-to-end with atomic stock deduction and a printable Z-report.
- [ ] A guest customer can order from a storefront with COD or prepaid, track the order, and receive notifications.
- [ ] Invoice numbering, tax breakdown, PDF export, credit notes, and voids behave per BR-09.
- [ ] Admin can view and manage shops, plans, and users; support access is audited (BR-03); suspension hides the shop from the marketplace.
- [ ] Tenant isolation is verified by automated cross-tenant tests and a penetration test pass.
- [ ] Android & iOS apps deliver login, POS, inventory, orders, and KPIs on Android 8.0+/iOS 13+.
- [ ] English + Urdu (RTL) UI, PKR formatting, and performance budgets NFR-001–005 are met.

### 10.2 Phase 2 release criteria

- [ ] Marketplace discovery: cross-shop search, local-first results, per-shop carts, and the shop directory.
- [ ] Courier API integration (booking, labels, tracking webhooks) with manual fallback.
- [ ] Public API plus signed webhooks with the BR-18 retry policy.
- [ ] Offline POS queue per BR-15 and NFR-033.
- [ ] Loyalty points, store credit, customer return flow, support tickets, and scheduled reports.

### 10.3 Phase 3 release criteria

- [ ] AI recommendations, multi-country localization, custom domains and themes, customer wallet, automated payouts, and accounting-package integration.

### 10.4 Traceability (business goals ↔ requirements)

| Business goal | Modules |
| --- | --- |
| Shops run without buying a domain | FR-ONB-003, FR-STF-001, BR-14 |
| Barcode-driven inventory | FR-BAR-001–007, FR-CAT-003, FR-CAT-004 |
| Fast local selling (POS) | FR-POS-001–010, NFR-001, NFR-026 |
| Orders, invoices, shipping | FR-ORD-*, FR-INV-*, FR-SHP-*, BR-09, BR-11 |
| Subscription revenue | FR-SUB-001–012, FR-PAY-004, FR-PAY-005, BR-13, BR-16 |
| Platform control & trust | FR-ADM-001–011, FR-AUTH-006, FR-AUTH-007, BR-02, BR-03, NFR-014–021 |
| Pakistan-ready launch | FR-LOC-001–005, FR-PAY-001, FR-SHP-003, FR-SHP-005, §2.5 |

---

## 11. Open Questions

1. Final platform domain name (assumed clothmarket.pk).
2. Payment gateway provider — pending contract (JazzCash, Easypaisa, and bank cards via one PCI-DSS gateway).
3. Courier partners to integrate in Phase 2 (TCS, Leopard Courier, BlueEx, and others).
4. Hosting region and data-residency confirmation (Pakistan region preferred).
5. Default plan pricing, limits, and commission percentages — a business decision.
6. CNIC verification depth: manual KYC-lite versus a verification-service integration.
7. Whether the launch ships a bilingual POS or an Urdu-only POS mode first.
8. FBR sales-tax rates per clothing category — to be set as tax classes at launch.

---

## Appendix A: Revision History

| Version | Date | Author | Changes |
| --- | --- | --- | --- |
| 1.0 | 2025 | ClothMarket (SRS draft) | Initial release covering the full product vision with a phased roadmap (P1/P2/P3). |
| 1.4 | 2026-12-03 | ClothMarket + Claude (as-built) | Aligned with the implemented platform after four audit-and-remediation cycles: money-path PIN elevation, offline queue + dead-letter recovery, COD + prepaid-only payments, dunning/retention schedulers, disputes + moderation, support sessions, public track links, SECURITY DEFINER plan functions, admin-role enum removal, invoice composition, scoped customer mobile storefront (FR-APP-008 promoted to a scoped requirement — see docs/CustomerMobileStorefront-Scope.md). |

