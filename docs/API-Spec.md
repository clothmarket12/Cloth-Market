# API Specification — ClothMarket v1

**Derived from:** SRS-ClothMarket.md §4/§5 and Architecture.md. This specifies the internal REST API (v1) that the web and mobile clients consume, plus the third-party Public API (`/pub/v1`, FR-API-001…004, section 10). The authoritative machine-readable route table is `docs/openapi.yaml`, kept in sync with the Nest controllers by the `test:openapi` coverage gate.

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base URL | https://api.clothmarket.pk/api/v1 (domain per SRS open question 1) |
| Auth | Bearer JWT. Shop-scoped tokens carry a tenant claim; customer tokens are tenant-neutral; admin tokens carry an admin scope. The Public API (`/pub/v1`) uses a per-shop `X-Api-Key` header instead. |
| Format | JSON; timestamps ISO 8601 UTC (display in shop timezone); money as **integer paisa** in fields suffixed _paisa. |
| Idempotency | Idempotency-Key header (UUID) REQUIRED on POST checkout, refund, and payment endpoints; replayed responses cached 24 h (NFR-013). |
| Pagination | page (1-based) and page_size (max 100) → envelope { data: [], meta: { page, page_size, total } }. |
| Errors | RFC 7807 problem+json: { type, title, status, detail, code, field }. |
| Field names | JSON bodies use **camelCase** (Database-Schema.md: "snake_case in DB, camelCase in API/TS"). snake_case remains only in: DB columns and SQL function outputs; CSV/PDF export headers (sales, statements, COD, Z-report shapes); webhook payloads (outbox contract); the public dispute/report and return-request bodies (`order_number`, `order_item_id`, `target_type`, `target_id`); the checkout request body (`zone_id`, `redeem_points`); tenant request bodies (`tracking_no` on status/fulfill, `charge_paisa` on zones); public OTP responses (`expires_in`, `dev_code`, `access_token`); the pack list response; the tenant /returns list; and /reports/sales, /reports/statements and /reports/cod JSON (they share row shapes with the pinned CSV exports). |
| Rate limits | 429 + Retry-After; per-tenant quotas (NFR-008). The Public API uses the standard per-IP fixed window. |

**Error codes:** TENANT_SCOPE_VIOLATION, VALIDATION_ERROR, NOT_FOUND, PERMISSION_DENIED, PIN_REQUIRED, PIN_INVALID, STOCK_INSUFFICIENT, LIMIT_REACHED, GATEWAY_ERROR, SHOP_SUSPENDED, SLUG_TAKEN, INVALID_TRANSITION, ORDER_NOT_FOUND, PENDING_EXISTS, QTY_EXCEEDS, ITEM_NOT_IN_ORDER, RETURN_NOT_FOUND, ALREADY_RESOLVED, AUTH_REQUIRED, REFRESH_INVALID, TOTP_REQUIRED, TOTP_INVALID, TOTP_REPLAYED, API_KEY_REQUIRED, API_KEY_INVALID, API_KEY_SCOPE_FORBIDDEN, TENANT_UNAVAILABLE, TENANT_CHECK_UNAVAILABLE, MEMBERSHIP_REVOKED, USER_BLOCKED, RATE_LIMITED, INVOICE_NOT_FOUND, ALREADY_VOIDED, CANNOT_VOID_CREDIT_NOTE, IDEMPOTENCY_KEY_REUSED, LABEL_UNKNOWN_CODE, LABEL_BATCH_TOO_LARGE, NOTIFICATION_NOT_FOUND, OWNER_REQUIRED, PLAN_NOT_FOUND, NO_SUBSCRIPTION, ALREADY_CANCELLED, PAYMENT_REQUIRED, SUBSCRIPTION_INACTIVE, SUBSCRIPTION_CHECK_UNAVAILABLE, CART_COMPLETED.

## 2. Auth (FR-AUTH-001…007)

| Endpoint | Purpose |
| --- | --- |
| POST /auth/otp/request | { phone, purpose: login|reset|staff_invite } → { expires_in }; 502 SMS_SEND_FAILED when the SMS gateway cannot deliver the code (public) |
| POST /auth/otp/verify | { phone, code, purpose, totp?, tenant_id? } → { access_token, refresh_token, user{ …, memberships[] } } (public) |
| POST /auth/refresh | { refresh_token, tenant_id? } → new tokens + user{ …, memberships[] } (public) |
| POST /auth/logout | { refresh_token? } → { logged_out: true } (public) |
| POST /auth/pin/set | owner/manager/admin: { pin, phone? } → { updated: true, ok: true } (BR-10) |
| POST /auth/pin/verify | { pin, purpose: pos_sensitive } → { elevation_token } (BR-10) |
| GET /auth/pin/status | → { configured: boolean } whether a Manager PIN is set for the caller |
| POST /auth/2fa/enroll | → { secret, otpauth_url } (FR-AUTH-007) |
| POST /auth/2fa/disable | { code } → { disabled: true } |
| GET /auth/2fa/status | → { enabled, pending } |
| POST /auth/2fa/verify | { code } → { valid: true } |

Sensitive POS requests send elevation_token in the X-Elevation-Token header (X-Pos-Elevation is also accepted as an alias); the server validates expiry (5 min), single-use jti burn, and purpose.

> Email + password login is **planned (not implemented)** — auth is OTP-only in v1.
> Staff invites live at POST /staff/invite (owner; FR-AUTH-003), not under /auth.

## 3. Catalog, Variants, Stock (FR-CAT-001…007)

| Endpoint | Notes |
| --- | --- |
| GET /products?search&category&status&page | search covers name, SKU, barcode |
| POST /products | create with nested variants (example B) |
| GET /products/{id} | product + variants + stock |
| PATCH /products/{id} | edit fields; status transitions |
| DELETE /products/{id} | soft-archive product (status=archived, returns {archived:true}; order history preserved) |
| POST /products/{id}/variants | add variant row (VariantInput; barcode defaults to SKU) |
| PATCH /products/{id}/variants/{variantId} | price, barcode, threshold |
| POST /products/{id}/variants/{variantId}/stock/adjust | { delta, reason: received|damaged|count_adjustment|sale|return, note } → stock ledger row |
| GET /stock-movements?variant&from&to&page&page_size | ledger view (append-only, newest first) → { data, meta } |
| GET /categories | category list |
| POST /categories | { name, parent_id?, sort_order? } → 201 (owner) |
| PATCH /categories/{categoryId} | { name?, parent_id?, sort_order? } (owner) |
| DELETE /categories/{categoryId} | (owner) |
| POST /catalog/media/presigned-url | { filename (≤255), contentType: image/jpeg|image/png|image/webp, sizeBytes? ≤ 5MB } → presigned upload URL (owner) |
| POST /catalog/media/upload | multipart field "file", 5MB cap, mimetype-validated → saved media record (owner) |

> Product CSV import (FR-CAT-007) is **deferred**: it is not part of the v1 internal API.
> CSV *export* ships today (reports + dashboard); an import endpoint will be specified when it is built.

## 4. Barcodes & Labels (FR-BAR-001…006)

| Endpoint | Notes |
| --- | --- |
| GET /barcodes/lookup?code&type | → { variant, product } or 404 with suggest_create: true |
| GET /barcodes/{code} | look up a variant by EAN/barcode |
| GET /labels/{code}?count=1-10&format=pdf|svg | label PDF/SVG for one SKU/barcode (FR-BAR-005/006) |
| POST /labels/batch | { codes[] (≤50), format? } → PDF/SVG sheet (owner); 400 LABEL_BATCH_TOO_LARGE, 404 LABEL_UNKNOWN_CODE |

> GET /printers (paired Bluetooth/network printers) is **planned (not implemented)**.
> POST /barcodes/attach (external EAN-13/UPC-A attachment, BR-07) is **planned (not implemented)**.

## 5. POS (FR-POS-001…008)

| Endpoint | Notes |
| --- | --- |
| POST /pos/carts | { device_id } → cart (multiple open carts per device) |
| POST /pos/carts/{id}/items | { barcode? sku? variantId, qty } — scan or search path |
| POST /pos/carts/{id}/discount | { type: percent|amount, value, reason? } — elevation header if above threshold (FR-POS-002) |
| POST /pos/carts/{id}/customer | { phone } — attaches or quick-creates customer (FR-CRM-003) |
| POST /pos/carts/{id}/hold | hold cart; POST /pos/carts/{id}/resume restores |
| POST /pos/carts/{id}/checkout | full payload in example A; returns order, invoice, receipt_url, change_due_paisa |
| POST /pos/checkout | atomic single-call checkout (mobile dead-letter flow): { items: [{ barcode?, sku?, variantId?, qty }], payments: [{ method: cash, amountPaisa }], discount?: { type, value, reason? }, customer?: { phone?, name? }, redeem_points?, device_id? } + Idempotency-Key |
| POST /pos/quote | read-only totals preview: { items: [{ variantId, qty }], discount? } — same tax/discount math as checkout, no stock or PIN side effects |
| GET /pos/checkout/idempotency/{key} | read-only probe, always 200: { status: completed|in_progress|not_found, receipt } |
| GET /pos/tax-classes | { tax_classes: [{ code, rate_bps, label? }] } — tenant tax classes for POS display totals (empty list → shared defaults) |
| POST /pos/returns | { invoiceId, items: [{ variantId, qty, reason }], refundMethod: cash|original } → credit_note (FR-POS-006) |
| GET /pos/z-report?from&to&staff_id | shift summary (FR-POS-007) |

> PATCH /pos/carts/{id}/items/{itemId} (line-item qty/price/discount edit) is **planned (not implemented)**.

## 6. Orders, Invoices, Shipping (FR-ORD-*, FR-INV-*, FR-SHP-*)

| Endpoint | Notes |
| --- | --- |
| GET /orders?status&from&to&q | q = order number, customer phone, SKU |
| GET /orders/{id} | full order + timeline |
| POST /orders/{id}/status | { to: confirmed|processing|shipped|delivered|cancelled, tracking_no?, reason? } — validated against BR-11 |
| GET /orders/{id}/invoice | invoice record (JSON); print-ready A4 PDF at GET /invoices/{id}/pdf |
| POST /orders/{id}/fulfill | { courier?, tracking_no } → marks shipped (FR-SHP-002) |
| POST /orders/{id}/cod-delivered | { cod_amount_paisa } → delivered + COD reconciliation (FR-SHP-003) |
| POST /orders/{id}/pickup-code | issue a pickup OTP, or verify with { code } (FR-SHP-004) |
| GET /orders/{id}/shipment | shipment incl. gateway booking id, label_url, booking_warning (FR-SHP-002/005) |
| GET /orders/{id}/pack-list | printable pack list: order, customer, line items (FR-SHP-002) |
| POST /invoices/{id}/void | { reason } + elevation header (FR-INV-004) |
| GET /invoices/{id} | invoice record |
| GET /invoices/{id}/pdf | print-ready A4 invoice PDF |
| GET /shipping/zones | shop delivery zones |
| POST /shipping/zones | create a delivery zone (FR-SHP-001) |
| PATCH /shipping/zones/{zoneId} | { city?, areas?, charge_paisa?, free_above_paisa?, delivery_days?, active? } |
| DELETE /shipping/zones/{zoneId} | delete a delivery zone |
| GET /shipping/couriers | courier provider catalog (FR-SHP-005) |
| POST /shipping/couriers | { code, name?, enabled?, base_url?, tracking_url? } (owner) |
| PATCH /shipping/couriers/{providerId} | update or enable/disable a provider (owner) |

> GET /invoices (invoice history list) is **planned (not implemented)** — use GET /invoices/{id} and order records.
> GET /credit-notes (credit note list, FR-INV-003) is **planned (not implemented)** — credit notes are returned inline by POST /pos/returns.

## 7. Customers & Storefront (public)

| Endpoint | Notes |
| --- | --- |
| GET /customers?q | shop-scoped customer list (FR-CRM-001) |
| GET /customers/{id} | detail + contacts + addresses + orders + invoices + notes (FR-CRM-002) |
| POST /customers | { phone, name?, email?, city?, addresses?, notes? } → 201; 409 CUSTOMER_EXISTS on duplicate phone (owner) |
| PATCH /customers/{id} | { name?, email?, city?, addresses?, notes? }; null clears email/city/notes (owner) |
| DELETE /customers/{id} | soft-archive — order history preserved (owner) |
| POST /customers/merge | { keep_id, merge_id } (FR-CRM-002) |
| POST /storefront/otp/request | { slug, phone } → { expires_in, dev_code? } (public; FR-STF-006) |
| POST /storefront/otp/verify | { slug, phone, code } → { access_token, user } customer session token (public) |
| GET /storefront/me | customer token: profile, order history, return status |
| PATCH /storefront/me/profile | { email?, city? } (customer token) — FR-CRM-001 email/city capture |
| PATCH /storefront/me/addresses | { addresses[] } replace the address book (customer token) |
| POST /storefront/disputes | { order_number, reason (≤1000), phone?, slug? } + optional customer Bearer token → open dispute in the platform moderation queue; 409 DISPUTE_EXISTS, 404 ORDER_NOT_FOUND (E14/CM-076). UI: track + account screens (public) |
| POST /storefront/reports | { target_type: shop|product, target_id (≤120), reason (≤1000) } + optional customer Bearer token → content report; anonymous allowed; 404 TARGET_NOT_FOUND (E14/CM-077). UI: shop hero + product cards (public) |
| GET /s/{slug} | public shop + categories + featured (FR-STF-001) |
| GET /s/{slug}/zones | public shop delivery zones |
| GET /s/{slug}/products?category&q&page&page_size | public catalog (FR-STF-002) |
| GET /s/{slug}/products/{id} | public product detail |
| POST /s/{slug}/checkout | { customer: {name, phone, address (min 3)} | customer_token, zone_id?, payment: cod, redeem_points?, expected_total_paisa?, items: [{ variantId, qty }], Idempotency-Key } → order + invoice + trackingToken + trackUrl (FR-STF-004) |
| POST /s/{slug}/cart/quote | { items: [{ variantId, qty }], zone_id? } → per-line live price/tax/stock + subtotal/tax/shipping/total paisa — same pricing path as checkout, no persistence (cms-012). Checkout accepts optional expected_total_paisa → 409 PRICE_CHANGED with a fresh quote |
| GET /track/{orderNumber}?phone=&slug= | public order status timeline (FR-STF-005); strict rate tier — prefer /track/by-token/{token} |
| GET /track/by-token/{token} | public order status timeline by unguessable per-order token — no phone/number in the URL (F-035-TOKEN) |
| POST /returns | public return request { order_number, phone, order_item_id, qty, reason } (FR-ORD-008) |
| POST /returns/by-token/{token} | token-scoped return request { order_item_id, qty, reason } — no phone collected (public) |
| GET /returns?status | return request queue for the shop (staff/owner) |
| POST /returns/{id}/approve | { restock?, resolution? } approve + BR-05 ledger (shop) |
| POST /returns/{id}/reject | { note? } reject (shop) |
| GET /marketplace/search?q&city&max_price&page_size&before&before_id | public marketplace product search (keyset pagination, PERF-009); max_price in paisa filtered in SQL before pagination (PERF-022) |
| GET /marketplace/shops | public marketplace shop directory (Cache-Control: public, max-age=60, PERF-010) |
| POST /shops/register | { slug, name, owner_phone, code, city?, owner_name? } → registered pending shop; phone proven by shop_register OTP; no owner UUID in response (public onboarding) |

## 8. Reports (FR-RPT-001…003)

| Endpoint | Notes |
| --- | --- |
| GET /dashboard/kpis?from&to | KPI cards for the shop |
| GET /reports/sales?from&to&format=json|csv|pdf | sales report |
| GET /reports/sales/trend?from&to | sales trend series |
| GET /reports/statements?from&to | financial statements (CSV/PDF) |
| GET /reports/cod?from&to&format=json|csv | COD reconciliation report |

> Exports (format=csv|pdf) and the COD CSV export are capped at `REPORT_MAX_EXPORT_ROWS` (default 20,000 rows); exceeding returns 400 `{ code: REPORT_TOO_LARGE }`. The COD JSON path is uncapped. KPI, trend, Z-report and COD totals are computed in SQL aggregates (PERF-003); CSV exports stream (PERF-003/PERF-020) and PDFs are built off the event loop in a worker thread (PERF-020).

> **Refund periodization (rpt-03):** refunds count in the window where the credit note was *issued* (its `created_at`), not the source sale's window — an operational cash-flow view. An in-window refund of an older sale reduces that window's net sales; a refund issued after the window ends does not touch it. `refund:original` credit notes attribute to the source order's first payment method regardless of when that order was created (rpt-02).

> GET /reports/inventory, GET /reports/tax, GET /reports/customers and GET /reports/refunds are **planned (not implemented)**.

## 9. Admin (FR-ADM-001…009)

| Endpoint | Notes |
| --- | --- |
| GET /admin/shops?q&status&plan&include_deleted&limit&cursor | all shops, newest first; server-side search (name/slug/city) + `status` (pending/approved/suspended/deleted) + `plan` (name or id) filters, keyset-paginated via `{ data, meta: { next_cursor, has_more, total } }` (adm-09). The pending queue is `status=pending`; the Deleted tab also sends `include_deleted=true` |
| GET /admin/shops/{id} | full shop record for the in-console support workspace: owner contact, products/orders/invoices/customers counts, settings, subscription (FR-ADM-001) |
| POST /admin/shops/{id}/approve | approve a shop (FR-ADM-002) |
| POST /admin/shops/{id}/reject | { reason? } → sets suspended with reason |
| POST /admin/shops/{id}/suspend | { reason? } read-only suspension |
| POST /admin/shops/{id}/reactivate | reactivate a suspended shop |
| POST /admin/shops/{id}/delete | { reason? } soft-delete (BR-13) |
| POST /admin/shops/{id}/restore | restore a deleted shop |
| POST /admin/shops/{id}/support-session | { reason } → { code, expires_in: 120 } — one-time support code, audited (BR-03/adm-06). The scoped token is never returned here |
| POST /admin/support-session/exchange | { code (^[0-9a-f]{32}$) } → { scoped_token, expires_in: 900 } — one-time, unauthenticated (the code is the bearer). 400 SUPPORT_CODE_INVALID on reuse/expiry |
| POST /admin/shops/{id}/subscribe | { plan_id, cycle: monthly|yearly, reason? (≤200) } — the only path that activates paid plans (SEC-002); reason is recorded as the retired row's cancelReason (admin-reassign) |
| POST /admin/shops/{id}/subscription/cancel | { reason? } cancel a shop's subscription |
| POST /admin/shops/{id}/subscription/verify | verify a captured payment and activate the pending plan (dash-08) |
| GET /admin/kpis | platform KPIs |
| GET /admin/plans | all plans incl. inactive |
| POST /admin/plans | { name, monthly_price_paisa, yearly_price_paisa, limits?, commission_bps?, commission_cap_paisa?, active? } (FR-SUB-002) |
| PATCH /admin/plans/{id} | edit a plan |
| POST /admin/billing/run-dunning | run an overdue-subscription dunning pass |
| GET /admin/outbox | outbox stats + stuck + recent events |
| POST /admin/outbox/{id}/retry | reset a failed/dead/stuck outbox event to pending |
| GET /admin/platform/settings | typed platform settings (FR-ADM-007): schema rows with masked previews (raw values exposed only for boolean/integer controls) plus read-only legacy keys |
| PATCH /admin/platform/settings | { key (^[a-z0-9._-]{1,64}$), value (≤512) }. Only wired keys are writable: `shop.auto_approve` (boolean — auto-approves new registrations), `audit.retention_days` (integer 30-3650 — `prune_audit_log` window), `sms.gateway_url` (http(s) URL, write-only). 400 SETTING_UNKNOWN / SETTING_RESERVED / SETTING_IS_SECRET / SETTING_INVALID_VALUE; an empty value clears back to the schema default |
| GET /admin/users?search&page&page_size | all users (password_hash/totp_secret never selected) |
| POST /admin/users/{id}/status | { status: active|blocked } block or unblock a user (FR-ADM-004) |
| GET /admin/reports?kind=dispute|content&status&page&page_size | dispute & moderation queue (FR-ADM-005/006) |
| GET /admin/reports/{id} | case detail: report + reporter + target + case history |
| POST /admin/reports/{id}/resolve | { action: resolve|dismiss, ruling?: ruled_buyer|ruled_shop, resolution? (≤1000) } |
| POST /admin/reports/{id}/remedy | { action: refund|cancel, amount_paisa?, note? } financial/order remedy |
| POST /admin/reports/{id}/moderate | { action: approve|remove|ban, note? } content moderation |
| POST /admin/reports/bulk | { ids[] (≤100), action: resolve|dismiss|approve|remove|ban, resolution? } |
| GET /admin/audit-log?action&actor&tenant_id&from&to&limit&cursor&format=json|csv | immutable log (FR-ADM-008), newest first. JSON returns `{ data, meta: { next_cursor, has_more, total } }` with joined `actor_label`/`tenant_name`; `from`/`to` are inclusive ISO timestamps; `format=csv` streams the FULL filtered range (capped at `REPORT_MAX_EXPORT_ROWS`, 400 REPORT_TOO_LARGE past it) with the header `at,actor,tenant_id,action,resource,reason` and a `TOTAL,<n>` footer (adm-15) |

> GET /admin/analytics/mrr|churn|gmv|commission, GET /admin/disputes, GET /admin/moderation, GET /admin/settings, DELETE /admin/shops/{id} and PATCH /admin/shops/{id}/subscription are **planned (not implemented)** — use the routes above (reports queue, platform/settings, POST delete, subscribe/cancel/verify).

> `sms.gateway_url` is writable for forward-compatibility but reserved: the notification worker reads the endpoint from environment variables (`SMS_GATEWAY_URL` / `SMS_API_URL` / `SMS_WEBHOOK_URL`), which take precedence; the stored value is write-only and not consumed yet (SEC-011).

## 10. Public API (v1)

Versioned third-party API (FR-API-001…004) authenticated with a per-shop API key.

**Auth.** Send the key in the `X-Api-Key` header. Keys are created via POST /api-keys (owner); they carry the `cm_` prefix, only the SHA-256 hash is stored server-side, and lookup uses the `api_key_lookup` SECURITY DEFINER function (migrations 010/027). The tenant middleware resolves the tenant from the key, so RLS applies exactly as for internal endpoints. Errors: 401 API_KEY_REQUIRED (missing header), 401 API_KEY_INVALID (unknown/inactive key), 403 TENANT_UNAVAILABLE (tenant not active), 503 TENANT_CHECK_UNAVAILABLE (fail-closed lookup failure).

**Scopes.** Keys carry a scope list; an empty list defaults to `[products:read, orders:read]`:

| Scope | Grants |
| --- | --- |
| products:read | GET /pub/v1/products and GET /pub/v1/products/{productId} |
| orders:read | GET /pub/v1/orders and GET /pub/v1/orders/{orderId} (PII-redacted, see below) |
| orders:pii | full customerSnapshot on order reads |
| * | everything, including orders:pii |

Missing scopes → 403 API_KEY_SCOPE_FORBIDDEN. Keys are tenant-scoped and carry across versions.

**Endpoints.**

| Endpoint | Notes |
| --- | --- |
| GET /pub/v1/products?search&q&page&page_size | active products only. Envelope: { data: Product[], total, meta: { page, page_size, total } } |
| GET /pub/v1/products/{productId} | one active product with variants and stock; 404 NOT_FOUND for unknown or non-active |
| GET /pub/v1/orders?status&page&page_size | orders list. Envelope: { data: Order[], total, meta: { page, page_size, total } } — same shape as products |
| GET /pub/v1/orders/{orderId} | one order; 404 NOT_FOUND |

**PII redaction** (orders). Unless the key carries `orders:pii` or `*`: `customerSnapshot.address` is dropped, `customerSnapshot.phone` is masked to its last 4 digits, and `customerSnapshot.name` is kept. Every `timeline` entry is reduced to `{ status, at }` — this reduction applies even when PII is granted.

**Pagination.** `page` is 1-based; `page_size` clamps to 1–100 (default 20). Exception: GET /marketplace/search is keyset-paginated — pass `before`+`before_id` (the `cursor` string and `product_id` of the last row of the previous page; echo `cursor` verbatim, never the ms-truncated `created_at`); rows are a bare array and include `created_at` + `cursor` (PERF-009).

**Rate limits.** Standard fixed window per identity (verified JWT `sub`) or client IP: 429 RATE_LIMITED with Retry-After; production default 120 requests/min (`RATE_LIMIT_MAX`, 60s window; 5000 in dev/test). /health is exempt. The standard tier is enforced by an in-process token bucket per API instance (no database write per request); each instance pushes its consumed delta to `rate_limit_buckets` every `RATE_LIMIT_SYNC_MS` (default 10s) and clamps its local bucket while the global count exceeds the limit, so multi-instance deployments stay near the configured ceiling. The strict tier (auth/OTP, POS checkout, returns, void, order tracking) and the checkout tier (storefront/POS-cart checkout, `RATE_LIMIT_CHECKOUT_MAX` 60/min) keep the per-request persisted path for cluster-accurate limits.

**Versioning.** `/pub/v1` is the URL-path version. Breaking changes get a new version path (`/pub/v2`, …); existing keys remain valid across versions. One pre-announcement correction: GET /pub/v1/orders adopted the {data, total, meta} envelope in place (Phase 3, APIDB-010) — the bare-array shape had been documented for one commit with zero known consumers, so no /pub/v2 was opened; this is not precedent for future in-place breaking changes.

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

## 12. Integrations (api-keys + webhooks)

| Endpoint | Notes |
| --- | --- |
| POST /api-keys | { name, scopes?: [products:read|orders:read|orders:pii] } → key record incl. the plaintext api_key, shown once (owner) |
| GET /api-keys | list keys (hashes only, no plaintext; owner) |
| DELETE /api-keys/{keyId} | deactivate a key (owner) |
| POST /webhooks | { url } → endpoint record with pinned_ips from DNS pinning (owner) |
| GET /webhooks | list webhook endpoints (owner) |
| DELETE /webhooks/{endpointId} | deactivate an endpoint (owner) |

## 13. Billing & Subscriptions (FR-SUB-001…003)

| Endpoint | Notes |
| --- | --- |
| GET /plans | public plan catalogue (FR-SUB-002) |
| GET /subscriptions/me | own subscription; 404 NO_SUBSCRIPTION |
| POST /subscriptions/subscribe | { plan_id, cycle: monthly|yearly, payment_ref? } (owner). Paid plans land as pending_payment — self-serve paid activation is unavailable until an admin verifies the captured payment via POST /admin/shops/{shopId}/subscription/verify (SEC-002); 404 PLAN_NOT_FOUND |
| POST /subscriptions/cancel | { reason? } cancel own subscription (owner); 404 NO_SUBSCRIPTION, 409 ALREADY_CANCELLED |

## 14. Operations (staff, notifications, loyalty, shop settings)

| Endpoint | Notes |
| --- | --- |
| GET /staff | staff list (owner/manager/staff) |
| POST /staff/invite | { phone, role: staff|manager|owner, name? } (owner; FR-AUTH-003) |
| PATCH /staff/{userId} | { role: staff|manager|owner } change a staff role (owner) |
| DELETE /staff/{userId} | remove staff (owner) |
| GET /notifications?unread=true|false&limit=N | inbox list; 400 INVALID_UNREAD / INVALID_LIMIT; limit capped at 100 |
| GET /notifications/unread-count | → { unread } |
| POST /notifications/read-all | mark all read |
| POST /notifications/{id}/read | mark one read (idempotent); 404 NOTIFICATION_NOT_FOUND |
| GET /loyalty?phone= | → { phone, balance, history, config } customer loyalty balance + history (400 without phone) |
| GET /shop/settings | own shop settings (owner) |
| PATCH /shop/settings | { name?, city?, phone?, address?, logo_url?, banner_url?, return_policy?, invoice_prefix? (≤10), tax_classes?, loyalty_config?, extra? } (owner) |
| GET /shop/onboarding | read-only shop setup checklist (owner) |
| GET /metrics | Prometheus text metrics (in-process HTTP counters, DEV-011); gated by `METRICS_ENABLED=true` — 404 when disabled (public, no tenant data) |

## 15. Worked Examples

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
      "images": [ "https://storage.clothmarket.pk/i/upload_id_1.jpg", "https://storage.clothmarket.pk/i/upload_id_2.webp" ],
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

## 16. Data Types (summary)

| Type | Definition |
| --- | --- |
| Money | integer paisa |
| OrderStatus | pending, confirmed, processing, shipped, delivered, cancelled, returned |
| PaymentMethod | accepted: cash (POS), cod (storefront). card, jazzcash, easypaisa, split are DB-reserved — no API accepts them until a client implements them (cs-11) |
| PaymentStatus | pending, paid, failed, refunded, partially_refunded |
| TaxClass | platform + per-shop configurable (e.g., zero, textile, std) with rate_bps |
| FulfillmentStatus | unfulfilled, packed, shipped, delivered, picked_up, returned |
| Variant | id, sku, barcode, size, color, pricePaisa, compareAtPaisa, stock, lowStockThreshold |
| Order | id, number, source, status, totals (subtotal/discount/tax/shipping), customer snapshot, items[], timeline[], trackingToken (storefront checkout), trackingNo (fulfilled) |
| Invoice | id, number, type (sale|credit|subscription), totals, taxBreakdown[], pdfUrl |
