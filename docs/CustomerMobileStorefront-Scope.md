# Customer Mobile Storefront — Scope (Flutter)

**Status:** Scoped for approval · **Owner:** ClothMarket · **App:** `apps/mobile-storefront` (new, Flutter)
**Backend:** zero API work required — the public storefront surface is already client-agnostic.

---

## 1. Goal

A **customer-facing Flutter app** for the public storefront — browse shops and products, cart, COD checkout, order tracking, returns and disputes — with full parity against `apps/web-storefront` (the same IDs, statuses, money math, and terminology the four audits enforced).

**Non-goals (v1):** shop staff/POS features (that stays in `apps/mobile`), payments other than COD (none exist server-side today), offline-first selling (this is a buyer app — online-first with graceful retry), push notifications (P3, needs FCM infra).

## 2. Architecture

- **New monorepo app** `apps/mobile-storefront`, sibling of `apps/mobile` — reuses the monorepo conventions, CI jobs, and the release pipeline (signing keystore flow, SBOM).
- **Shared code:** `packages/shared` (money-in-paisa parsing/formatting, phone normalization, tax, contracts) — the same library the POS app and the web already consume. **Port the POS app's API client skeleton** (`ApiException` problem-body decoding, single-flight token refresh, timeout budget) with the **customer-token lane** (`/auth/otp/request+verify` with `purpose: login`, `Authorization: Bearer`, **never** the dev-header lane).
- **Session:** customer access + refresh token in `flutter_secure_storage` (mirrors the staff app's secure-storage policy); customer tokens are storefront-scoped by the tenant middleware (enforced server-side already).
- **Networking:** HTTPS only (no cleartext/LAN mode — unlike the POS app, this is an internet app; the release NSC stays strict).
- **State:** Riverpod or plain provider-light ChangeNotifier following the POS app's house style; cart lives **server-side** on the storefront cart endpoints exactly like the web.

## 3. Public API surface (already exists, web-verified)

| Flow | Endpoints (relative to `/api/v1`) |
|---|---|
| Home directory + search | `GET /marketplace/shops`, `GET /marketplace/search` (q, city, max_price, page cursors) |
| Shop + products | `GET /s/:slug`, `GET /s/:slug/products` (search, page, page_size) |
| Product | `GET /s/:slug/p/:id` |
| Cart / checkout | storefront cart + `POST /s/:slug/checkout` (idempotency-key, OTP-gated loyalty balance) + `GET /s/:slug/checkout/:key/status` (recovery probe) |
| Auth (customer) | `POST /auth/otp/request` / `POST /auth/otp/verify` (`purpose: login`, customer JWT) |
| Order tracking | `GET /track/by-token/:token` (public, phone-less) |
| Account | orders list, return requests (`/returns/by-token`), disputes (`/storefront/disputes`), addresses, in-app notifications inbox |
| Config | plans, shipping zones (via shop/checkout routes as the web does) |

## 4. Screens / flows

1. **Home** — directory grid (city filter + "show all"), marketplace search (debounced, aborts predecessor), price-cap badge (URL reverse-sync parity), category chips, bento links. Empty / error / retry states per the web contracts.
2. **Shop** — shop header (verified badge, city), product list w/ search + pagination, per-product detail sheet.
3. **Cart & Checkout** — guest cart → customer details → shipping zone/slots → COD + loyalty points (OTP-gated balance with the same PIN/OTP elevation UX as web) → **idempotency-key minted once per checkout attempt and reused on ambiguous failures** (the SYS2-SF-001 contract) → confirmation with the public tracking link (`/track?t=`).
4. **Track order** — token-scoped status timeline with the **localized status labels incl. `refunded`** (the XSYS-002 fix).
5. **Account** — OTP sign-in, orders, per-item return requests, disputes (file + status), addresses, notification inbox (in_app items incl. the tracking link).
6. **Recovery UX** — 429/409/ambiguous-failure handling identical to the web (never mint a new key on an unresolved checkout).

## 5. Cross-surface consistency (audit-mandated)

- Money: integer paisa everywhere; `parsePaisaFromDecimalString`-style exact parsing (≤2 decimals, comma-aware) — same contract as dashboard/mobile POS.
- Dates: PKT day boundaries where the web shows day-level grouping.
- Statuses/terminology: the shared label maps (shop status, subscription status, order status incl. `refunded`), en/ur parity dictionaries.
- Pricing/tax: server-computed (never client tax) — display via `formatPaisa` from `packages/shared`.

## 6. Phases & effort (t-shirt, one engineer)

- **P0 — Foundation (2 wks):** app shell, API client + customer session, home browse + search. Gate: parity e2e against the existing harness (tier-4-style) on the same public API.
- **P1 — Purchase path (3 wks):** shop/products/cart/checkout COD + loyalty OTP, confirmation + tracking link. Gate: checkout e2e + idempotency recovery test.
- **P2 — Account (2 wks):** OTP login, orders, returns, disputes, inbox, addresses. Gate: account flows e2e.
- **P3 — Hardening (2 wks):** ur localization, a11y, deep links (`clothmarket://s/:slug`, `/track?t=`), FCM push (needs infra decision), app-store release (reuse signing + release.yml artifacts).
- **P4 — Parity polish (ongoing):** golden contract tests (Dart serializer vs the committed fixtures, like the POS app), visual parity review vs web.

## 7. Risks / open questions

1. **Push notifications** — no FCM/project infra exists; P3 needs a Firebase project + a notification-subscription endpoint decision (API change).
2. **App-store release** — the existing keystore/signing pipeline covers one app; a second app needs its own keystore/package id (`pk.clothmarket.storefront` suggested) + store listings.
3. **Cart semantics** — confirm the storefront cart endpoints' exact shape for mobile (the web's cart is client-side until checkout? Verify `cart` persistence server-side before P1 starts).
4. **Guest vs signed-in parity** — decide whether guest checkout is allowed in v1 or sign-in-first (recommend guest checkout matching the web).
5. **URL sharing** — share links open in the browser or the app (deep-link decision, P3).
