# ClothHub M-Series Requirements — Controlled Brief v3.16

**Purpose:** A concise milestone-by-milestone implementation brief for the full approved ClothHub SRS. This document summarizes the required outcomes; it does not replace the detailed SRS, approved decisions, 161-row requirement traceability matrix, domain specifications, API contracts or acceptance tests.

**Scope authority:** Master SRS v3.5, Approved Decision Register DEC-001–DEC-024, and the latest available v3.16 requirement/milestone mapping records. Current execution and gate authority is `VERSION_PRECEDENCE_v3_19.txt` and `10_PROJECT_CONTROL_v3_19/`. Phasing changes delivery order, not approved product scope.

## Requirement baseline

The current traceability register contains **161 functional requirements: 158 MUST and 3 SHOULD**. Every requirement must have an owner, implementation location, tests and acceptance evidence before its milestone is closed.

> **Sequencing rule:** M0 → M1 → M2 → M3 must be proven before M4 begins. Later milestones must respect their data and workflow dependencies. Do not label a milestone complete from documents or static source checks alone; require passing runtime, integration, security and acceptance evidence.

## Milestone briefs

### M0 — Security, database and offline foundations

**Required:** Tenant isolation on every API, record, file, search, export, job and event; PostgreSQL/RLS defence in depth; encrypted transport/storage, secret and key management; MFA/step-up and immutable audit for privileged actions; safe uploads and tenant-scoped signed media access; incident response, vulnerability management and tested backup/restore. Establish approved mobile SQLite and desktop local PostgreSQL offline data foundations. Also establish default-deny subscription entitlement hooks, data classification/purpose/retention metadata, privacy/audit hooks, shared UX state contract, request correlation/telemetry, idempotency/outbox/recovery primitives and CI/test policy from the beginning.

**Exit evidence:** Restricted non-owner/non-superuser database roles; positive and negative cross-tenant RLS tests; key/secret and file-access tests; context cleanup across requests, exceptions and workers; offline crash/recovery tests; restore and security-drill evidence.

**SRS IDs:** TEN-003, SEC-001, SEC-002, SEC-003, SEC-004, DBX-001, DBX-002, OFF-DB-001, OFF-DB-002, MEDIA-SEC-001.

### M1 — Laravel API foundation

**Required:** API-first Laravel modular monolith; versioned REST/OpenAPI contracts; secure authentication and middleware pipeline; tenant-context resolution; consistent JSON errors; request correlation and version headers; rate limits; database-independent liveness, dependency-aware readiness and safe build metadata; structured logging and automated tests. Define the versioned country tax quote/invoice snapshot interface and enforce fail-closed entitlement checks before modules are built.

**Exit evidence:** Composer lockfile install; Laravel boot and route registration; health/readiness/meta behavior; authentication, middleware, error, throttling and request-context tests; OpenAPI/route parity; full PHPUnit suite.

**SRS mapping:** Cross-cutting technical foundation supporting all functional requirement groups; the traceability register groups the related identity/application surface requirements under M1/M2 rather than assigning a separate M1 family.

### M2 — Identity, authorization and tenant onboarding

**Required:** Verified email/phone identity, secure recovery, OTP/passwordless options, MFA and session revocation; separate global identity and business memberships; tenant application and lifecycle; business/country/currency/timezone/owner details and terms; tenant groups, brands, branches, stock locations and registers; granular tenant-defined RBAC with contextual scope; maker-checker, thresholds, re-authentication and separation of duties. Establish the app-surface obligations while implementing their functional journeys in the relevant later client milestones.

**Exit evidence:** Registration, verification, recovery, token issue/revoke and MFA tests; atomic tenant bootstrap; legal-entity/branch/location access checks; lifecycle transition and reviewer/resubmission rules; tenant/branch/resource permission denial tests; no self-approval; all tested under restricted DB roles.

**SRS IDs:** IDN-001, IDN-002, TEN-001, TEN-002, TEN-004, AUTHZ-001, AUTHZ-002, AUTHZ-003, APP-001, APP-002, APP-003, APP-004.

**Clarification:** APP-001–APP-004 are full-platform obligations (Customer Flutter, Merchant/Staff Flutter, Windows Desktop POS, responsive storefront/marketplace/admin web). M2 delivers only identity, secure session, navigation shell and app build pipeline. Customer Flutter journeys are accepted in M8/M9; Merchant Flutter feature journeys in M4/M6/M7; Desktop POS package/peripheral journeys in M5/M6; storefront/marketplace web in M9; Tenant/Platform Admin features progressively in M2/M12. Final whole-platform certification is M14.

### M3 — Product catalogue and variant management

**Required:** Apparel parent product/style and sellable SKU variants; size/color/fit/fabric/pattern/season/custom attributes; bulk variant matrix and variant media; taxonomy, brands, collections, materials/care, localized content, size charts and SEO; retail/wholesale/MRP/sale/promotion and branch/channel price books with effective dates; barcode aliases and printing; optional bundles/kits/gift cards/alterations/fabric-by-length; ordered image gallery; uploaded video 15–60 seconds and no more than 720p; validated YouTube embeds; Public/Private visibility with private products excluded from public channels but usable by authorized staff.

**Exit evidence:** PostgreSQL migrations/rollback and RLS; uniqueness and relationship constraints; matrix idempotency/concurrency; deterministic price resolution; barcode tests; upload scanning, signed URLs, image/video probe/transcode and YouTube verification; public/private denial and indexing/CDN behavior. Public publication stays fail-closed until public read/search/media paths are proven.

**SRS IDs:** CAT-001, CAT-002, CAT-003, CAT-004, CAT-005, CAT-006, CAT-MEDIA-001, CAT-VIDEO-001, CAT-VIDEO-002, CAT-VIS-001.

### M4 — Inventory ledger and warehouse management

**Required:** Immutable stock movement ledger by tenant, SKU and stock location; authoritative on-hand, reserved, allocated, available, in-transit, damaged, quarantine and sellable quantities; approved receiving; barcode-assisted stock counts, variance review and approval; transfer request/approval/dispatch/partial receipt/discrepancy/closure; reservations with expiry/cancellation/channel priority; damage, defect, display, sample, quarantine, vendor-return and write-off dispositions; low-stock, replenishment, aging, valuation and landed-cost reporting.

**Exit evidence:** Every movement records source, actor, time, reason and reference; balances reconcile to the ledger; concurrency/locking and duplicate-command tests pass; reservation releases exactly once; unauthorized receipts/adjustments fail; WAC valuation reproduces from source movements.

**SRS IDs:** INV-001, INV-002, INV-003, INV-004, INV-005, INV-006, INV-007, INV-008.

### M5 — Device lifecycle and offline quotas

**Required:** Certified OS/browser/device/peripheral matrix for scanner, camera, receipt/label printer and cash drawer; signed desktop installation; device enrollment and identity; configuration, controlled updates, rollback and recovery; device key lifecycle and revocation; signed device-specific stock quota leases with limits, branch/register scope, issue/renew/expire/revoke and reconciliation lifecycle. M5 owns issuance and lifecycle; M6 consumes leases in offline sale commands.

**Exit evidence:** Every certified device/peripheral combination passes install, enrollment, update/rollback and recovery tests; revoked/expired devices cannot submit new offline commands; quota leases prevent multi-device oversell and are auditable.

**SRS IDs:** DEV-001, DEV-002.

### M6 — Sync engine and POS clients

**Required:** Shared server-authoritative prices, taxes, promotions, stock, orders and payment rules across Mobile, Desktop and Web POS; HID/Bluetooth/camera/manual barcode input; cart, hold/resume, quotations, customer attachment, governed discounts/overrides; cash/digital/split/partial/account tenders; receipts, invoice numbering, returns/exchanges/refunds/store credit; register shifts, floats, cash-in/out and settlement. Offline mode must be explicitly bounded per client and use durable command queues, unique device/sequence IDs, idempotent replay, retry/backoff, conflict/recovery and M5-issued signed stock quota leases. Browser Web POS remains cache/draft-only; it is not parity with native offline sales.

**Exit evidence:** Same transaction produces consistent records across clients; no duplicate sale on replay; no silent stale price/tax/permission/payment/stock conflict; tender totals reconcile; receipts and shift settlements reconcile; interruption and end-of-day recovery tests pass on all supported clients.

**SRS IDs:** POS-001, POS-002, POS-003, POS-004, POS-005, POS-006, POS-007, POS-008, OFF-001, OFF-002, OFF-003, OFF-004, OFF-SYNC-001, OFF-QUOTA-001.

### M7 — Procurement and supplier portal

**Required:** Purchase requisitions, supplier quotes/comparison, approval thresholds, purchase orders/revisions/cancellation/acknowledgement; advance shipping notice; full/partial receiving with damage/rejection/discrepancy and optional lot/serial capture; supplier bills, advances, credit notes and purchase returns as source documents linked to PO/receipt; supplier portal restricted to invited retailer relationships. M7 owns document lifecycle; M11 owns AP/GL posting and subledger reconciliation.

**Exit evidence:** Only accepted receipt quantities update stock; purchase/receipt/AP references reconcile; approvals and supplier scope are enforced; supplier cannot discover unrelated tenants.

**SRS IDs:** PRC-001, PRC-002, PRC-003, PRC-004.

### M8 — Customer CRM and loyalty

**Required:** Separate global shopper identity from each tenant’s CRM profile and history; addresses, preferences, purpose-specific consent, segmentation, notes, privacy requests and PII field masking; loyalty rules, tiers, earn/redeem/expire and reversal ledger, campaigns and customer preference enforcement where enabled. M8 defines versioned loyalty/order event contracts; M9 proves earn/redeem/refund/return reconciliation.

**Exit evidence:** Tenant A cannot read Tenant B customer data; PII access/export follows role and purpose; loyalty balances reconcile to orders, refunds and expiry; opt-outs suppress non-permitted communication.

**SRS IDs:** CRM-001, CRM-002.

### M9 — Orders, storefronts and marketplace

**Required:** Reproducible order snapshots for seller, SKU, price, tax, discount, payment and fulfillment; parent marketplace order and seller suborders; order state machine, inventory reservation, partial fulfillment, multi-shipment, cancellation, returns, exchange, refund, dispute and RTO. Deliver independent themed tenant storefronts, custom domain/SSL, SEO and responsive browsing/search/filter/variant/cart/checkout. Marketplace seller verification, agreements, eligibility, commission/fee/tax/shipping allocation, statements, payout eligibility/holds and governance/moderation/appeals. Add promotions, loyalty/gift-card/store-credit and consent-controlled campaigns.

**Exit evidence:** Tenant/content/domain isolation; variant price/availability revalidated server-side; seller/shipment/commission/refund allocations reconcile; illegal state transitions denied; suspended/unapproved sellers blocked; payout never marked paid without provider evidence; campaign consent/opt-out tests pass.

**SRS IDs:** ORD-001, ORD-002, ORD-003, ORD-004, WEB-001, WEB-002, WEB-003, MKT-001, MKT-002, MKT-003, MKT-004, MKTG-001, MKTG-002, MKTG-003.

### M10 — Payments, shipping and integrations

**Required:** Provider-neutral payment adapters for intent/confirm/status/refund/signed webhooks/settlement/payout references; never trust client redirect as payment proof; preserve provider account, method, currency, fee, status and references. Shipping serviceability/rates/labels/pickup/tracking/delivery evidence/cancellation/reverse shipment; multiple packages and partial dispatch; COD remittance, failed delivery, reattempt, RTO and carrier claims. Standard provider credentials, signatures, timeout/retry, dead-letter and idempotent recovery.

**Exit evidence:** Duplicate webhooks/retries do not duplicate captures/refunds; provider statements and payouts reconcile; shipping events retain normalized/raw carrier evidence; COD and shipment quantities reconcile; country/provider certification and fallback drills pass.

**SRS IDs:** SHP-001, SHP-002, SHP-003, PAY-001, PAY-002, PAY-003, INT-001, INT-002.

### M11 — Accounting, tax and workforce

**Required:** Full double-entry chart of accounts, fiscal periods, opening balances and controlled journals; source-linked postings for sales/returns/tax/payment fees/procurement/inventory/cash/marketplace commissions; AR/AP, cash/bank and bank reconciliation; inventory costing/COGS/landed cost/write-offs; trial balance, P&L, balance sheet, cash flow, tax, sales and settlement reports. Country-versioned tax, invoice numbering, credit notes and correction/cancellation/submission states. M1 defines a versioned tax quote/invoice snapshot contract; M6/M9 consume immutable snapshots; M11 completes statutory tax, invoice and reporting integration. Staff profiles/employment/branch roles; shifts, attendance, correction, leave, timesheets and approvals; optional commissions/incentives and payroll preparation/export.

**Exit evidence:** Functional-currency debits equal credits; closed periods reject unauthorized posting; posted records are immutable and corrected by reversal/adjustment; subledgers reconcile to GL and bank; historical tax documents reproduce their applied rule version; HR corrections are reasoned and approved.

**SRS IDs:** TAX-001, TAX-002, ACC-001, ACC-002, ACC-003, ACC-004, ACC-005, ACC-006, HR-001, HR-002, HR-003.

### M12 — SaaS subscriptions and platform administration

**Required:** Mandatory Core Platform plus versioned module catalogue; individual modules/bundles with dependency/conflict/country/tier rules; Starter/Professional/Business/Enterprise and custom negotiated contracts; country price books, currency, billing frequency/tax; metering/quotas for users, branches, devices, SKUs, orders, storage, API and AI; immutable entitlement snapshots; upgrade/downgrade/proration, trial/renewal/cancellation/failure/retry/grace/restriction/suspension/reactivation without data deletion; invoicing, credit/payment/refund/tax reconciliation. Platform and tenant admin, scoped reports/exports, notifications, advanced historical and enterprise/API migration (MIG-005/006), data export/offboarding/retention/legal hold/deletion/anonymization. Basic master-data and opening-position migration start in M2/M3/M4/M11 (MIG-001..004).

**Exit evidence:** Every API/job/integration enforces entitlement; invoices and meters reconcile; recovery restores correct entitlements; export/offboarding and deletion workflows are auditable; custom contracts have approval and acceptance evidence.

**SRS IDs:** SUB-001, SUB-002, SUB-003, ADM-001, ADM-002, RPT-001, RPT-002, NTF-001, OPS-001, OPS-002, SAAS-001, SAAS-002, SAAS-003, SUB-004, SUB-005, SUB-006, SUB-007, SUB-008, SUB-009, SUB-010, SUB-011, SUB-012, SUB-013, SUB-014, SUB-015, SUB-016, SUB-017.

### M13 — AI Voice Agent and assistant

**Required:** Optional merchant voice agent for mobile/desktop POS and customer-facing assistant for approved marketplace/storefront channels; Whisper speech recognition, llama.cpp local/edge inference and TTS adapters; explicit microphone/recording controls; context-limited orchestration; only allowlisted typed tools; server-side RBAC/entitlement/business-rule rechecks; risk-tiered confirmations/step-up; draft-first actions; clarification for low-confidence/ambiguous requests; local/regional deployment and approved fallback; English/Urdu/Hindi/Bengali and code-switch retail vocabulary benchmarks with proposed numeric WER/intent/entity/task/safety/latency targets requiring owner ratification; minimal audio/transcript retention; model/prompt/tool versioning, licensing and rollback; usage metering and safe conventional fallback.

**Exit evidence:** No AI path bypasses normal APIs or authorizations; destructive/payment/refund/role actions require confirmation; tenant boundaries and prompt-injection defenses pass; low-confidence/outage fallback is safe; device/language privacy and cost benchmarks meet approved targets.

**SRS IDs:** AIV-001, AIV-002, AIV-003, AIV-004, AIV-005, AIV-006, AIV-007, AIV-008, AIV-009, AIV-010, AIV-011, AIV-012, AIV-013, AIV-014, AIV-015, AIV-016, AIV-017, AIV-018, AIV-019, AIV-020.

### M14 — Production certification and country launch

**Required:** PKR/INR/BDT and English/Urdu/Hindi/Bengali locales including Urdu RTL and regional date/number/address rules; versioned country packs for identifiers, tax/invoice/credit-note numbering, fiscal periods, consent and retention; legal/provider/merchant market approvals. Privacy classification/minimization/consent/retention/legal hold/deletion; role-specific navigation and complete loading/empty/error/offline/denied/success states; workload-based performance SLOs; availability and RPO/RTO with monitoring and restore drills; idempotent/recoverable critical transactions; automated unit, integration, contract, authorization, security, performance, accessibility and E2E tests. Final acceptance of review policies and sentiment insights. Review creation, delivered-order eligibility, seller response and human moderation are built with M9 orders/customer journeys; M13/M14 own multilingual sentiment quality and whole-platform review certification.

**Exit evidence:** Country-specific legal/data residency/provider approvals; security and accessibility sign-off; performance and capacity tests against approved targets; backup/restore and DR drills; production monitoring/support readiness; reviews and sentiment never alter stars or automatically suppress negative comments.

**SRS IDs:** REG-001, REG-002, REG-003, PRIV-001, UX-001, NFR-001, NFR-002, NFR-003, NFR-004, REV-001, REV-002, REV-SENT-001, REV-MOD-001.

## Current source/runtime status at v3.14

| Milestone | Source baseline | Runtime/release state |
|---|---|---|
| M0 | Security, database, RLS/grants and offline foundation source present | **OPEN** — PostgreSQL/Composer/PHPUnit proof required |
| M1 | Laravel API foundation source present | **OPEN** — Laravel boot/routes/PHPUnit proof required |
| M2 | Partial identity/tenant onboarding source present | **OPEN** — restricted-role database and lifecycle tests required |
| M3 | Catalogue/variant source slice present | **OPEN** — migration/RLS/media/runtime acceptance required |
| M4 | Specification/reference model | Not implemented as a vertical slice |
| M5 | Offline schemas/protocol primitives | Device lifecycle not implemented |
| M6 | Offline schemas/API contracts and verification primitives | Full POS clients and sync service not implemented |
| M7–M9 | Specifications | Not implemented as complete vertical slices |
| M10 | Architecture/provider adapter plan | Country providers not selected/certified |
| M11 | Accounting reference structures/guards | Full finance, tax and HR modules not implemented |
| M12 | Subscription/platform specifications | Not implemented |
| M13 | AI architecture/specifications | Voice agents not implemented |
| M14 | Cross-cutting requirements | Production certification and country rollout not started |

## Dependency and sequencing notes

1. Close M0–M3 runtime gates before accepting M4.
2. M4 inventory events and balances are prerequisites for reliable procurement, POS stock effects, marketplace availability and inventory accounting.
3. M5 device enrollment/quotas precede production offline sales in M6.
4. M6 POS, M7 procurement, M8 CRM and M9 orders/marketplace share customer, stock, payment and fulfillment contracts; define those contracts before parallel work.
5. M10 provider integration must not make payment or courier providers authoritative for ClothHub accounting/order state.
6. M11 postings must consume immutable source events and subledger references; do not duplicate business rules in accounting.
7. M12 entitlements must be enforced by the backend across every module and queued job, not only by UI visibility.
8. M13 AI uses the same allowlisted APIs and policies as human users; it is not a privileged execution path.
9. M14 is a release gate over the whole platform, not a substitute for earlier milestone acceptance.


## v3.16 dependency corrections (normative)

| Requirement area | Primary owner | Later integration / acceptance |
|---|---|---|
| APP-001..004 | M2 identity/session/shell only; actual client journeys downstream | Customer app M8/M9; Merchant app M4/M6/M7; Desktop M5/M6; web storefront/marketplace M9; advanced admin M12; whole-platform certification M14. |
| OFF-QUOTA-001 | M5 issues, signs, scopes, renews, expires and revokes leases | M6 consumes and reconciles leases during offline POS. |
| PRC-003 | M7 supplier bill/advance/credit/return source documents | M11 AP/GL posting and reconciliation. |
| MKT-003 | M9 seller ledger, reserve, eligibility, holds, approval and payout instruction | M10 provider payout execution, webhooks and settlement reconciliation. |
| CRM-001/002, MKTG-002 | M8 customer consent and loyalty event/ledger contract | M9 order/refund/return/wishlist integration; M11 stored-value accounting. |
| TAX-001/002 | M1 tax quote/invoice snapshot contract | M6/M9 checkout snapshots; M11 statutory tax/invoice/reporting. |
| PRIV-001, SAAS-003, UX-001, NFR-003/004 | M0/M1 foundation hooks and policies | Every milestone applies; M12 automation/billing; M14 whole-platform certification. |
| MIG-001..004 | M2 template/mapping/dry-run/cutover framework; M3/M4 master/opening stock data | M7/M8 data domains; M11 finance opening balances/reconciliation. |
| MIG-005/006 | M12 historical snapshots and enterprise/API migration | Integrate with M9/M11 domain contracts; no historical reposting. |
| REV-001/002/REV-MOD-001 | M9 review CRUD/eligibility/report/human moderation | M13/M14 sentiment model and multilingual certification. |

## Added migration requirements

MIG-001 through MIG-006 are additive MUST requirements approved into the v3.5 scope baseline. They bring the canonical catalogue to **161 requirements: 158 MUST and 3 SHOULD**. Full definitions and acceptance are in Master SRS Section 21 and the RTM.

## Open gates - do not invent approvals

The 24 approved decisions retain IDs DEC-001..DEC-024 exclusively. Unresolved execution detail is tracked separately as OPEN-GATE-001..OPEN-GATE-017 in `01_APPROVED_DECISIONS/OPEN_DECISION_GATES_v3_16.csv`. Country/provider/legal, funds-flow contract, pricing, accounting policy, hardware, AI models and performance ratification remain open until signed by accountable owners.

## Full traceability and precedence

- Detailed requirement-by-requirement register: `00_AI_AGENT_GUIDE/REQUIREMENT_TRACEABILITY_v3_16.csv`.
- Approved product decisions: `01_APPROVED_DECISIONS/APPROVED_DECISION_REGISTER.md` (DEC-001–DEC-024).
- Detailed functional and technical requirements: `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/`.
- Current gate and sequencing authority: `CLAUDE.md`, `00_AI_AGENT_GUIDE/IMPLEMENTATION_PLAN.md`, `10_PROJECT_CONTROL_v3_19/` and `VERSION_PRECEDENCE_v3_19.txt`.

When this brief and a detailed normative specification differ, follow the approved decision register and current implementation-precedence document; raise a traceability issue rather than silently changing scope.


## v3.19 current-files-only note

This is the latest available detailed M-Series milestone brief (v3.16). Any v3.14/v3.16 gate-status or implementation-precedence references elsewhere in earlier package snapshots are superseded by `VERSION_PRECEDENCE_v3_19.txt` and `10_PROJECT_CONTROL_v3_19/`. The milestone scope and sequencing remain subject to Master SRS v3.5.
