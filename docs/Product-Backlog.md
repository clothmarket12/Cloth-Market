# Product Backlog — ClothMarket

**Derived from:** [SRS-ClothMarket.md](<SRS-ClothMarket.md>) and [MVP-Scope.md](<MVP-Scope.md>). Each story references the SRS requirement it implements. Priority: **Must** = release-blocking, **Should** = important but negotiable. Size: S/M/L (story points to be agreed in estimation).

---

## Phase 1 — MVP Epics & Stories

### E1 · Tenancy & Subscriptions
- **CM-001** (Must, M): As a shop owner, I want my shop to be a fully isolated tenant so no other shop can ever see my data. — FR-SUB-001, BR-01/02
- **CM-002** (Must, M): As a platform admin, I want to define plans (price, limits, commission) so the platform monetizes flexibly. — FR-SUB-002
- **CM-003** (Must, S): As a new owner, I want a 14-day trial with visible countdown and limits so I can try before paying. — FR-SUB-003
- **CM-004** (Must, L): As an owner, I want to subscribe monthly/annual via the PKR gateway and receive an invoice so billing is self-service. — FR-SUB-004
- **CM-005** (Must, S): As an owner, I want upgrades instant and downgrades at cycle end so plan changes are predictable. — FR-SUB-005
- **CM-006** (Must, M): As a shop owner, I want clear dunning, suspension, grace, and deletion behavior so I never lose data without warning. — FR-SUB-006/007/008, BR-13
- **CM-007** (Must, M): As a shop owner, I want plan limits enforced server-side with upgrade prompts so limits are trustworthy. — FR-SUB-009
- **CM-008** (Should, S): As an owner with two shops, I want a shop switcher so I can manage both from one account. — FR-SUB-010

### E2 · Identity & Access
- **CM-009** (Must, M): As any user, I want phone+OTP signup/login (and email+password) so login works without an email. — FR-AUTH-001/002
- **CM-010** (Must, M): As an owner, I want to invite staff with specific permissions and deactivate them instantly. — FR-AUTH-003
- **CM-011** (Must, S): As a user, I want password rules and OTP-based reset. — FR-AUTH-004
- **CM-012** (Must, S): As an owner, I want sensitive POS actions (price override, big discounts, refunds, voids) PIN-gated and audited. — FR-AUTH-005, BR-10
- **CM-013** (Must, M): As a platform admin, I want server-side RBAC with denied-access logging. — FR-AUTH-006
- **CM-014** (Must, S): As a platform admin, I want mandatory 2FA on my account. — FR-AUTH-007

### E3 · Onboarding & Storefront
- **CM-015** (Must, L): As an owner, I want a guided wizard (shop info, CNIC, slug) so I can set up in minutes. — FR-ONB-001, BR-14
- **CM-016** (Must, S): As an owner, I want a clear Pending→Approved flow with notifications. — FR-ONB-002
- **CM-017** (Must, M): As an owner, I want a branded storefront at /s/{slug} (logo, banner, hours, policies, zones). — FR-ONB-003/004
- **CM-018** (Must, M): As an owner, I want to configure tax classes, invoice numbering, and thresholds. — FR-ONB-005, BR-09

### E4 · Catalog & Inventory
- **CM-019** (Must, S): As an owner, I want a clothing category tree I can extend and reorder. — FR-CAT-001
- **CM-020** (Must, M): As an owner, I want products with images, prices, tax class, and status. — FR-CAT-002
- **CM-021** (Must, L): As an owner, I want a size/color variant matrix with per-variant SKU, barcode, price, and stock. — FR-CAT-003, BR-06
- **CM-022** (Must, M): As an owner, I want stock adjustments with reasons and an immutable movement ledger. — FR-CAT-004
- **CM-023** (Must, S): As an owner, I want low-stock alerts per threshold. — FR-CAT-005, BR-08
- **CM-024** (Must, S): As an owner, I want search by name/SKU/barcode plus bulk actions. — FR-CAT-006
- **CM-025** (Should, M): As an owner, I want CSV import/export with an error report. — FR-CAT-007 (import deferred: removed from the v1 internal API spec, audit APIDB-018; CSV export ships today)

### E5 · Barcodes & Labels
- **CM-026** (Must, M): As staff, I want camera/HID scanning to find the exact variant instantly. — FR-BAR-001, NFR-001
- **CM-027** (Must, S): As staff, I want an unknown scan to offer create-product prefilled. — FR-BAR-002
- **CM-028** (Must, M): As an owner, I want Code 128 labels (single/batch) to thermal printer or A4 PDF. — FR-BAR-003/005
- **CM-029** (Must, S): As an owner, I want to attach manufacturer EAN-13/UPC-A codes to products. — FR-BAR-004, BR-07
- **CM-030** (Should, S): As an owner, I want bulk label printing for a stock batch. — FR-BAR-006

### E6 · POS
- **CM-031** (Must, L): As staff, I want a cart built by scan/SKU/search with quantity, price, and customer. — FR-POS-001
- **CM-032** (Must, M): As staff, I want per-item/order discounts with a PIN threshold. — FR-POS-002
- **CM-033** (Must, L): As staff, I want cash/card/JazzCash/Easypaisa and split payments with change calculation. — FR-POS-003, BR-04
- **CM-034** (Must, S): As staff, I want hold/resume carts with auto-expiry. — FR-POS-004
- **CM-035** (Must, L): As staff, I want sale completion to atomically deduct stock, create the invoice, and print/share the receipt. — FR-POS-005, BR-05/09
- **CM-036** (Must, M): As staff, I want returns/exchanges referencing the original invoice with credit notes and stock restore. — FR-POS-006, FR-INV-003
- **CM-037** (Must, M): As staff, I want an end-of-day Z-report per shift. — FR-POS-007
- **CM-038** (Should, S): As staff, I want quick keys for hot products. — FR-POS-008

### E7 · Invoices
- **CM-039** (Must, M): As an owner, I want compliant invoices (numbering, tax breakdown, NTN/STRN fields). — FR-INV-001, BR-09
- **CM-040** (Must, M): As staff, I want PDF/thermal export and WhatsApp/SMS/email sharing. — FR-INV-002
- **CM-041** (Must, S): As an owner, I want invoice history with filters, reprint, and audited void. — FR-INV-004
- **CM-042** (Should, S): As a customer, I want a QR code on the invoice for self-view. — FR-INV-005

### E8 · Orders & Fulfillment
- **CM-043** (Must, L): As a shop, I want the full order status model with timelines and role-gated transitions. — FR-ORD-001/002/005, BR-11
- **CM-044** (Must, M): As a shop, I want correct stock reservation/deduction by payment type. — FR-ORD-003, BR-05
- **CM-045** (Must, M): As a shop/customer, I want cancellations with automatic prepaid refunds. — FR-ORD-004, BR-12
- **CM-046** (Must, S): As a shop, I want order search by number/phone/SKU and filters. — FR-ORD-006
- **CM-047** (Must, M): As a shop, I want partial fulfillment and partial refunds. — FR-ORD-007
- **CM-048** (Must, M): As an owner, I want delivery zones with charges and free-delivery thresholds. — FR-SHP-001
- **CM-049** (Must, M): As a shop, I want a fulfillment screen with manual tracking entry and shipped marking. — FR-SHP-002
- **CM-050** (Must, M): As a shop, I want COD reconciliation feeding commission on delivered orders only. — FR-SHP-003, BR-16
- **CM-051** (Must, S): As a shop, I want pickup orders verified by OTP. — FR-SHP-004

### E9 · Payments & Payouts
- **CM-052** (Must, L): As a platform, I want one PCI-DSS gateway (tokenized cards, JazzCash, Easypaisa). — FR-PAY-001
- **CM-053** (Must, M): As a platform, I want prepaid status tracking with webhook reconciliation and manual mark-paid. — FR-PAY-002
- **CM-054** (Must, M): As a shop, I want gateway/cash refunds (full or partial). — FR-PAY-003, BR-12
- **CM-055** (Must, M): As a platform, I want configurable commission shown per order. — FR-PAY-004, BR-16
- **CM-056** (Must, M): As a shop, I want a monthly payout statement (PDF/CSV). — FR-PAY-005
- **CM-057** (Should, M): As a platform, I want settlement reconciliation with mismatch flags. — FR-PAY-006

### E10 · Customer Storefront
- **CM-058** (Must, M): As a customer, I want shop home, category, and product pages. — FR-STF-001
- **CM-059** (Must, S): As a customer, I want search, filters, and sorting. — FR-STF-002
- **CM-060** (Must, S): As a customer, I want my cart persisted (guest local / user server). — FR-STF-003
- **CM-061** (Must, L): As a customer, I want guest or registered checkout with COD/prepaid and zone-based shipping. — FR-STF-004
- **CM-062** (Must, M): As a customer, I want to track my order with a public status timeline and WhatsApp contact. — FR-STF-005
- **CM-063** (Must, M): As a registered customer, I want order history, addresses, and profile. — FR-STF-006

### E11 · Customer Management
- **CM-064** (Must, M): As a shop, I want a customer list with totals and merge by phone. — FR-CRM-001/002
- **CM-065** (Should, S): As staff, I want quick-add customer by phone at POS. — FR-CRM-003

### E12 · Notifications
- **CM-066** (Must, M): As a platform, I want email/SMS/WhatsApp/push channels with configurable providers. — FR-NTF-001
- **CM-067** (Must, M): As a platform, I want bilingual trigger templates with placeholders and delivery logs. — FR-NTF-002/003
- **CM-068** (Should, S): As a customer, I want per-channel notification preferences. — FR-NTF-004, BR-17

### E13 · Reports
- **CM-069** (Must, M): As a shop, I want dashboard KPIs (today/week/month). — FR-RPT-001
- **CM-070** (Must, L): As a shop, I want the report suite (sales, inventory, tax, customers, refunds) with CSV/PDF export. — FR-RPT-002
- **CM-071** (Must, M): As a platform admin, I want MRR/churn/GMV/commission analytics. — FR-RPT-003

### E14 · Admin Panel
- **CM-072** (Must, L): As an admin, I want to open any shop's workspace in an audited support view. — FR-ADM-001, BR-03
- **CM-073** (Must, M): As an admin, I want approve/suspend/reactivate/delete with marketplace hiding. — FR-ADM-002, BR-13
- **CM-074** (Must, M): As an admin, I want to change plans, waive payments, and issue credits. — FR-ADM-003
- **CM-075** (Must, M): As an admin, I want user management across the platform. — FR-ADM-004
- **CM-076** (Must, M): As an admin, I want a dispute queue with resolution actions. — FR-ADM-005
- **CM-077** (Must, M): As an admin, I want a moderation queue for reported content. — FR-ADM-006
- **CM-078** (Must, M): As an admin, I want platform settings (plans, providers, announcements). — FR-ADM-007
- **CM-079** (Must, M): As an admin, I want a searchable, immutable, exportable audit log. — FR-ADM-008, BR-03
- **CM-080** (Should, S): As an admin, I want operational health dashboards. — FR-ADM-009

### E15 · Mobile Apps (Android/iOS)
- **CM-081** (Must, S): As staff, I want login and shop switching. — FR-APP-001
- **CM-082** (Must, L): As staff, I want a POS mode with fast camera scanning, torch, checkout, and Bluetooth receipt printing. — FR-APP-002
- **CM-083** (Must, M): As staff, I want inventory management with camera photos and label printing. — FR-APP-003
- **CM-084** (Must, M): As staff, I want orders/fulfillment with tracking entry and COD marking. — FR-APP-004
- **CM-085** (Must, S): As staff, I want KPIs, alerts, and push notifications. — FR-APP-005
- **CM-086** (Must, S): As a shop, I want apps on Android 8.0+/iOS 13+ with tablet POS layout. — FR-APP-006

### E16 · Localization
- **CM-087** (Must, M): As any user, I want English + Urdu with correct RTL everywhere. — FR-LOC-001
- **CM-088** (Must, S): As any user, I want PKR amounts, local dates, and Karachi timezone. — FR-LOC-002

### E17 · Platform Foundations
- **CM-089** (Must, L): As a platform, I want automated cross-tenant isolation tests and an ASVS L2 security baseline. — NFR-014, BR-01/02
- **CM-090** (Must, M): As a platform, I want an append-only audit log retained 2 years. — BR-03, NFR-019
- **CM-091** (Must, M): As a platform, I want CI/CD, feature flags, observability, and backups (99.5% availability). — NFR-010/011/030/031

---

## Phase 2 — Backlog (condensed, epic level)

| Epic | Contents | Ref |
| --- | --- | --- |
| Marketplace discovery | **Partly done in the demo:** cross-shop search, shop directory, active-shop filtering (FR-MKT-001/002/003/005, migration 008) — remaining: local-first geo ranking | FR-MKT-001…007, UC-07 |
| Courier integrations | Booking, labels, tracking webhooks, reverse pickup; manual fallback | FR-SHP-005…007 |
| Offline POS | Local queue ≤ 200 sales, replay with conflict warnings | FR-POS-009, BR-15, NFR-033 |
| Public API & webhooks | Versioned REST API, per-shop keys, signed retrying webhooks | FR-API-001…004, BR-18 |
| Loyalty & store credit | Points, redemption, credit ledger, vouchers | FR-CRM-005, FR-PAY-007 |
| Returns portal & reviews | Customer return requests, moderated reviews, wishlist | FR-ORD-008, FR-STF-007 |
| Support & scheduling | Tickets, scheduled report emails, session management | FR-ADM-010, FR-RPT-004, FR-AUTH-008 |
| Urdu content | Urdu invoice template, bilingual product fields, SEO fields | FR-INV-006, FR-LOC-004, FR-ONB-006 |

## Phase 3 — Backlog (condensed, epic level)

| Epic | Contents | Ref |
| --- | --- | --- |
| Intelligence | Recommendations, trending, cohorts, forecasting | FR-MKT-007, FR-RPT-005, FR-CRM-006 |
| Globalization | Multi-country, multi-currency, custom domains & themes | §2.7 SRS, FR-ONB-004 |
| Financial automation | Automated payouts, JazzCash auto-debit, shop wallet extensions | FR-PAY-008 |
| Ecosystem | Customer shopping app, rider app, admin companion, plugin registry | FR-APP-008, FR-SHP-008, FR-ADM-011, FR-API-005 |

---

## Estimation & Sequencing Notes

1. **Suggested story-pointing session:** use CM-021, CM-031, CM-035, CM-061 as L-size benchmarks (matrix editor, POS cart, atomic checkout, online checkout).
2. **Build order** follows [MVP-Scope.md](<MVP-Scope.md>) milestones M1→M5: foundations → catalog/barcodes → POS/invoices → storefront/orders → billing/admin.
3. **Cross-cutting stories** (CM-089/090/091, CM-087, CM-066) span every milestone; they are continuous, not one-off.
4. Each P1 story's acceptance criteria trace to the FR IDs listed; the FRs carry the formal acceptance language.
