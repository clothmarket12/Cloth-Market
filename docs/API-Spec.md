# API Specification — ClothMarket v1

**Derived from:** SRS-ClothMarket.md §4/§5 and Architecture.md. This specifies the internal REST API (v1) that the web and mobile clients consume. The public third-party API is Phase 2 (FR-API-001…004); its conventions will match this document.

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base URL | https://api.clothmarket.pk/api/v1 (domain per SRS open question 1) |
| Auth | Bearer JWT. Shop-scoped tokens carry a tenant claim; customer tokens are tenant-neutral; admin tokens carry an admin scope. |
| Format | JSON; timestamps ISO 8601 UTC (display in shop timezone); money as **integer paisa** in fields suffixed _paisa. |
| Idempotency | Idempotency-Key header (UUID) REQUIRED on POST checkout, refund, and payment endpoints; replayed responses cached 24 h (NFR-013). |
| Pagination | page (1-based) and page_size (max 100) → envelope { data: [], meta: { page, page_size, total } }. |
| Errors | RFC 7807 problem+json: { type, title, status, detail, code, field }. |
| Rate limits | 429 + Retry-After; per-tenant quotas (NFR-008). |

**Error codes:** TENANT_SCOPE_VIOLATION, VALIDATION_ERROR, NOT_FOUND, PERMISSION_DENIED, PIN_REQUIRED, PIN_INVALID, IDEMPOTENCY_CONFLICT, STOCK_INSUFFICIENT, LIMIT_REACHED, GATEWAY_ERROR, SHOP_SUSPENDED, SLUG_TAKEN, INVALID_TRANSITION.

## 2. Auth (FR-AUTH-001…007)

| Endpoint | Purpose |
| --- | --- |
| POST /auth/otp/request | { phone, purpose: login|reset|staff_invite } → { expires_in }; 502 SMS_SEND_FAILED when the SMS gateway cannot deliver the code |
| POST /auth/otp/verify | { phone, code, purpose, totp?, tenant_id? } → { access_token, refresh_token, user{ …, memberships[] } } |
| POST /auth/login | { email, password } → tokens |
| POST /auth/refresh | { refresh_token, tenant_id? } → new tokens + user{ …, memberships[] } |
| POST /auth/logout | revoke session |
| POST /auth/staff/invite | owner only: { phone, role: staff, permissions[] } (FR-AUTH-003) |
| POST /auth/pin/set | owner/manager/admin: { pin, phone? } → { ok: true } (BR-10) |
| POST /auth/pin/verify | { pin, purpose: pos_sensitive } → { elevation_token } (BR-10) |

Sensitive POS requests send elevation_token in the X-Elevation-Token header (X-Pos-Elevation is also accepted as an alias); the server validates expiry (5 min), single-use jti burn, and purpose.

## 3. Catalog, Variants, Stock (FR-CAT-001…007)

| Endpoint | Notes |
| --- | --- |
| GET /products?search&category&status&page | search covers name, SKU, barcode |
| POST /products | create with nested variants (example B) |
| GET /products/{id} | product + variants + stock |
| PATCH /products/{id} | edit fields; status transitions |
| POST /products/{id}/variants | add variant row (VariantInput; barcode defaults to SKU) |
| PATCH /products/{id}/variants/{variantId} | price, barcode, threshold |
| POST /products/{id}/variants/{variantId}/stock/adjust | { delta, reason: received|damaged|count_adjustment, note } → stock ledger row |
| GET /stock-movements?variant&from&to&page&page_size | ledger view (append-only, newest first) → { data, meta } |

> Product CSV import (FR-CAT-007) is **deferred**: it is not part of the v1 internal API.
> CSV *export* ships today (reports + dashboard); an import endpoint will be specified when it is built.

## 4. Barcodes & Labels (FR-BAR-001…006)

| Endpoint | Notes |
| --- | --- |
| GET /barcodes/lookup?code&type | → { variant, product } or 404 with suggest_create: true |
| POST /labels/print | { variant_ids[], copies, template: size_40x25|size_30x20, target: printer_id|pdf } → print job (FR-BAR-003/005) |
| GET /printers | paired Bluetooth/network printers |
| POST /barcodes/attach | attach external EAN-13/UPC-A to a variant (BR-07) |

## 5. POS (FR-POS-001…008)

| Endpoint | Notes |
| --- | --- |
| POST /pos/carts | { device_id } → cart (multiple open carts per device) |
| POST /pos/carts/{id}/items | { barcode? sku? variantId, qty } — scan or search path |
| PATCH /pos/carts/{id}/items/{itemId} | qty, unit_price override (X-Pos-Elevation), discount |
| POST /pos/carts/{id}/discount | { type: percent|amount, value } — elevation header if above threshold (FR-POS-002) |
| POST /pos/carts/{id}/customer | { phone } — attaches or quick-creates customer (FR-CRM-003) |
| POST /pos/carts/{id}/hold | hold cart; POST /pos/carts/{id}/resume restores |
| POST /pos/carts/{id}/checkout | full payload in example A; returns order, invoice, receipt_url, change_due_paisa |
| POST /pos/returns | { invoiceId, items: [{ variantId, qty, reason }], refundMethod: cash|original } → credit_note (FR-POS-006) |
| GET /pos/z-report?from&to&staff_id | shift summary (FR-POS-007) |

## 6. Orders, Invoices, Shipping (FR-ORD-*, FR-INV-*, FR-SHP-*)

| Endpoint | Notes |
| --- | --- |
| GET /orders?status&from&to&payment_method&source&q | q = order number, customer phone, SKU |
| GET /orders/{id} | full order + timeline |
| POST /orders/{id}/status | { to: confirmed|processing|shipped|delivered|cancelled, tracking_no?, reason? } — validated against BR-11 |
| GET /orders/{id}/invoice | PDF (or thermal format via ?format=thermal) |
| POST /invoices/{id}/void | { reason } + elevation header (FR-INV-004) |
| GET /invoices?from&to&customer&staff | invoice history |
| GET /credit-notes?from&to | credit note list (FR-INV-003) |
| GET /shipping/zones | shop delivery zones; POST/PATCH to manage (FR-SHP-001) |
| POST /orders/{id}/fulfill | { courier?, tracking_no } → marks shipped (FR-SHP-002) |
| POST /orders/{id}/cod-delivered | { cod_amount_paisa } → delivered + COD reconciliation (FR-SHP-003) |
| POST /orders/{id}/pickup-code | issue/verify pickup OTP (FR-SHP-004) |
| GET /shipping/couriers | courier provider catalog; POST/PATCH to manage (per-shop enable/disable, FR-SHP-005) |
| GET /orders/{id}/shipment | shipment incl. gateway booking id, label_url, booking_warning (FR-SHP-002/005) |
| GET /orders/{id}/pack-list | printable pack list: order, customer, line items (FR-SHP-002) |

## 7. Customers & Storefront (public)

| Endpoint | Notes |
| --- | --- |
| GET /customers?q | shop-scoped customer list (FR-CRM-001); archived rows excluded unless archived=1 |
| GET /customers/{id} | detail + contacts + addresses + orders + invoices + notes (FR-CRM-002) |
| POST /customers | { phone, name?, email?, city?, addresses?, notes? } → 201; 409 CUSTOMER_EXISTS on duplicate phone (owner) |
| PATCH /customers/{id} | { name?, email?, city?, addresses?, notes? }; null clears email/city/notes (owner) |
| DELETE /customers/{id} | soft-archive — order history preserved (owner) |
| POST /customers/merge | { keep_id, merge_id } (FR-CRM-002) |
| PATCH /storefront/me/profile | { email?, city? } (customer token) — FR-CRM-001 email/city capture |
| GET /s/{slug} | public shop + categories + featured (FR-STF-001) |
| GET /s/{slug}/products?category&size&color&price_min&price_max&q&sort | public catalog (FR-STF-002) |
| GET /s/{slug}/products/{id} | public product detail |
| POST /s/{slug}/checkout | { customer: {name, phone, address} | customer_token, zone_id?, payment: cod|prepaid, redeem_points?, items: [{ variantId, qty }], Idempotency-Key } → order + invoice + tracking_token + track_url (FR-STF-004) |
| GET /track/{orderNumber}?phone=&slug= | public order status timeline (FR-STF-005); strict rate tier — prefer /track/by-token/{token} |
| GET /track/by-token/{token} | public order status timeline by unguessable per-order token — no phone/number in the URL (F-035-TOKEN) |
| POST /storefront/disputes | { order_number, reason (≤1000), phone?, slug? } + optional customer Bearer token → open dispute in the platform moderation queue; 409 DISPUTE_EXISTS, 404 ORDER_NOT_FOUND (E14/CM-076). UI: track + account screens |
| POST /storefront/reports | { target_type: shop\|product, target_id (≤120), reason (≤1000) } + optional customer Bearer token → content report; anonymous allowed; 404 TARGET_NOT_FOUND (E14/CM-077). UI: shop hero + product cards |

## 8. Reports (FR-RPT-001…003)

| Endpoint | Notes |
| --- | --- |
| GET /dashboard/kpis?from&to | KPI cards for the shop |
| GET /reports/sales?from&to&format=csv|pdf | sales report |
| GET /reports/inventory?format=csv | valuation + stock levels |
| GET /reports/tax?from&to&format=csv | tax summary per tax class (FBR filing support) |
| GET /reports/customers?format=csv | customer report |
| GET /reports/refunds?from&to | refunds report |

## 9. Admin (FR-ADM-001…009)

| Endpoint | Notes |
| --- | --- |
| GET /admin/shops?q&status&plan | all shops |
| GET /admin/shops/{id} | full shop record for the in-console support workspace: owner contact, products/orders/invoices/customers counts, settings, subscription (FR-ADM-001) |
| POST /admin/shops/{id}/support-session | { reason } → { scoped_token, expires_in: 900 } — audited (BR-03) |
| POST /admin/shops/{id}/approve | suspend | reactivate | lifecycle actions (FR-ADM-002) |
| DELETE /admin/shops/{id} | per BR-13 with confirmation |
| POST /admin/outbox/{id}/retry | reset failed/dead/stuck outbox event to pending |
| GET /admin/plans | plan catalogue; POST/PATCH to edit (FR-SUB-002) |
| PATCH /admin/shops/{id}/subscription | { plan_id, cycle, waive_next: bool, credit_paisa } (FR-ADM-003) |
| GET /admin/users?q | all users; POST /admin/users/{id}/block (FR-ADM-004) |
| GET /admin/disputes?status | queue; POST /admin/disputes/{id}/resolve { action: refund|cancel|in_favor_shop|in_favor_customer, note } (FR-ADM-005) |
| GET /admin/moderation?status | reported content; POST /admin/moderation/{id}/act (FR-ADM-006) |
| GET /admin/settings | platform settings; PATCH to update (FR-ADM-007) |
| GET /admin/audit-log?actor&tenant_id&action&from&to | immutable log (FR-ADM-008) |
| GET /admin/analytics/mrr | churn | gmv | commission | platform analytics (FR-RPT-003) |

## 10. Worked Examples

### Example A — POS checkout (FR-POS-003/005, BR-04)

Request:

    POST /pos/carts/c_9f2a/checkout
    Idempotency-Key: 8f14e45f-...-4c9b
    X-Pos-Elevation: eyJhbGci... (only if discounts exceed threshold)

    {
      "customer": { "phone": "03001234567" },
      "payments": [
        { "method": "cash", "amountPaisa": 558000 }
      ]
    }

Response 201:

    {
      "order": {
        "id": "ord_7c1d", "number": "ORD-2025-000123", "status": "confirmed",
        "totalPaisa": 558000, "paidPaisa": 558000,
        "source": "pos", "timeline": [ { "status": "confirmed", "at": "..." } ]
      },
      "invoice": {
        "number": "INV-2025-000457", "taxBreakdown": [ { "taxClass": "std", "rateBps": 1700, "amountPaisa": 94860 } ],
        "pdfUrl": null
      },
      "change_due_paisa": 0
    }

### Example B — Create product with variants (FR-CAT-003)

    POST /products

    {
      "name": "Embroidered Kameez", "brand": "Kashmir",
      "taxClass": "textile", "status": "draft",
      "images": [ "https://cdn.clothmarket.pk/i/upload_id_1.jpg", "https://cdn.clothmarket.pk/i/upload_id_2.webp" ],
      "variants": [
        { "size": "M", "color": "Red",  "sku": "KAM-M-RED",  "pricePaisa": 250000, "stock": 12 },
        { "size": "L", "color": "Red",  "sku": "KAM-L-RED",  "pricePaisa": 250000, "stock": 5 },
        { "size": "M", "color": "Blue", "sku": "KAM-M-BLUE", "pricePaisa": 260000, "stock": 0 }
      ]
    }

Response 201: product object with generated variant IDs and auto-assigned internal barcodes (Code 128 per BR-07).

### Example C — Errors

    { "type": "about:blank", "title": "Insufficient stock", "status": 409,
      "detail": "Variant KAM-L-RED has 2 in stock; 3 requested.",
      "code": "STOCK_INSUFFICIENT", "field": "variants[1].qty" }

    { "type": "about:blank", "title": "PIN required", "status": 403,
      "detail": "Discount exceeds the threshold configured by the shop owner.",
      "code": "PIN_REQUIRED", "field": "discount" }

## 11. Webhooks (P2 — FR-API-002, BR-18)

- Events: order.created, order.shipped, order.delivered, order.refunded, subscription.updated.
- Signature: `X-CM-Signature: t=<unix-seconds>,v1=<hex HMAC-SHA256>` where the MAC is
  computed over `t + "." + rawBody` with the per-shop secret (contract v1, APIDB-014).
  Receivers MUST reject deliveries where `|now - t| > 300s` — the signed timestamp
  provides replay protection, and `v1` leaves room for future scheme rotation.
- Delivery: 8 retries, exponential backoff; endpoint disabled after 20 consecutive
  failures. Disabling records a `webhook.disable` audit row and sends the owner an
  in-app `webhook_disabled` notification.
- Payload: { event, tenant_slug, tenant_id, occurred_at, data: { ... }, v: 1 } —
  `tenant_slug` is the documented field; `tenant_id` and `v` are additive for
  receivers written before the contract fix. Minimal PII (no customer CNIC ever).
- SSRF: URL must be https (dev loopback excepted); private/reserved/bogon targets are
  blocked; DNS is re-resolved at delivery. **DNS pinning (F-035):** the hostname's
  resolved public IPs are pinned at registration (`pinned_ips`) and must still match at
  delivery — drift or non-resolution fails the delivery.

## 12. Data Types (summary)

| Type | Definition |
| --- | --- |
| Money | integer paisa |
| OrderStatus | pending, confirmed, processing, shipped, delivered, cancelled, returned |
| PaymentMethod | cash, card, jazzcash, easypaisa, split |
| PaymentStatus | pending, paid, failed, refunded, partially_refunded |
| TaxClass | platform + per-shop configurable (e.g., zero, textile, std) with rate_bps |
| FulfillmentStatus | unfulfilled, packed, shipped, delivered, picked_up, returned |
| Variant | id, sku, barcode, size, color, pricePaisa, compareAtPaisa, stock, lowStockThreshold |
| Order | id, number, source, status, totals (subtotal/discount/tax/shipping), customer snapshot, items[], timeline[], tracking_token (storefront) |
| Invoice | id, number, type (sale|credit|subscription), totals, taxBreakdown[], pdfUrl |
