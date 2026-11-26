# ClothMarket — Final Audit Report

**Date:** 2026-10-01 (updated 2026-10-02)
**Scope:** Full-platform technical + forensic (workflow/UX/consistency) audit, followed by iterative remediation, Phase 0 security hardening, a full UI/UX redesign, Postgres-backed async delivery (outbox), and mobile hardening.
**Status of findings:** All P0/P1/Immediate findings **fixed and verified**. Remaining items are feature-scope backlog only (see §5). Post-audit work (§6–§8) shipped: customer accounts, returns portal, address book, low-stock alerts, security hardening (migrations 017–018), the full redesign across all four app surfaces, the Postgres outbox worker (migrations 019–020), and mobile connection-persistence + tab-refresh fixes.

---

## 1. Executive summary

Two audit passes were performed against the ClothMarket monorepo (NestJS 10.4 API, PostgreSQL 16 with RLS multi-tenancy, Vite React dashboards, Next.js storefront, Flutter POS):

1. **Technical/security audit** — produced P0/P1 findings across tenancy, auth, checkout integrity, billing, shipping, and integrations.
2. **Forensic audit** — produced Immediate/High/Medium findings across workflows, UX consistency, and contract alignment.

Every P0, P1, and Immediate finding has since been remediated in code + database, each verified by the live e2e suite, targeted probes, and browser verification. The platform now runs under a least-privilege database model with PIN elevation, RBAC, RFC 7807 errors, and rate limiting active.

A **Phase 0 hardening pass** (§6) followed the audit, closing the remaining security-surface gaps (role-surface checks, COD integrity, payment fences, loyalty race hardening, public SQL function hardening — migrations 016–018). The suite was extended to **154 checks across sections 1–23**.

Finally the platform received a **full UI/UX redesign** (§7): a design system built in `mockups/` (Marketplace P2P profile — teal `#0e6f66`, marigold, warm sand; Outfit + Manrope) and applied to web-storefront, web-dashboard, web-admin, and the Flutter mobile app, all verified in the integrated browser and by production builds.

On 2026-10-02 async delivery moved to a **Postgres-backed outbox worker** (§8, migrations 019–020) — Redis/BullMQ was deferred by decision, and the outbox keeps the enqueue contract unchanged so BullMQ can replace the poller later. The same day, on-device testing surfaced and fixed two mobile issues: connection settings now persist across relaunches and the Orders/Today tabs re-fetch on activation.

**Final state:** e2e **156/156** · `lint` green · `test` green · `build` green · CI includes a fresh-Postgres e2e job · all four surfaces verified in-browser and on a physical Android device.

---

## 2. Findings register (status key: ✅ fixed · 🔷 partial · ⏳ backlog)

### A. Security (SEC-*)
| ID | Finding | Severity | Status | Fix |
|----|---------|----------|--------|-----|
| SEC-01 | Client could forge `tenantId` in OTP verify body | P0 | ✅ | `tenantId` removed from DTO; identity resolved server-side via `role_assignments` (`auth.service.resolveIdentity`); production PIN flow derives phone from the caller's JWT |
| SEC-03 | Prepaid accepted without a configured gateway | P1 | ✅ | `PREPAID_UNAVAILABLE` gated on `GATEWAY_PROVIDER` |
| SSRF | Webhook URLs could target private/metadata endpoints | P0 | ✅ | `webhooks.assertSafeUrl`: https-only, blocks `169.254.169.254` + private ranges (pattern + DNS) |
| H-08 | Prod could boot with a public fallback JWT secret | P1 | ✅ | Boot-time fail if `NODE_ENV=production && !JWT_SECRET` |
| H-07 | No rate limiting (NFR-008) | High | ✅ | `RateLimitMiddleware` (per-IP fixed window, env-tunable, `429` + `Retry-After`, `/health` exempt). Redis-backed variant deferred (§5) |
| SEC-04 | Forged elevation tokens / PIN bypass | High | ✅ | `PinService.checkElevation` verifies signature + `elev` + purpose; e2e proves garbage tokens rejected |
| SEC-05 | Blanket DB grants to the app role | High | ✅ | Migration 013 least privilege: platform tables read-only, tenant tables RLS-scoped DML, `audit_log` append-only |
| SEC-06 | Role surfaces not enforced per route-prefix | P0 | ✅ | `TenantMiddleware` rejects customer JWTs outside `/api/v1/storefront/*` and role `api` outside `/api/v1/pub` with 403; checks run **outside** the jwt.verify try/catch |
| SEC-02 | POS accepted non-cash payments without a gateway | P1 | ✅ | Non-cash payments rejected `400 GATEWAY_UNAVAILABLE` unless `GATEWAY_PROVIDER==='sandbox-capture'` (same fence on storefront prepaid) |
| C-03 | COD orders could be force-delivered without cash | P1 | ✅ | `cod-delivered` requires `codFlag` (`400 NOT_COD_ORDER`); generic status endpoint rejects `to:'delivered'` with 409; `cod_amount_paisa` validated + persisted |
| SEC-07 | Loyalty redeem balance pre-check raceable | P1 | ✅ | Balance guard moved inside `post()`'s advisory lock (`minBalance` param), not a raceable pre-check |
| SEC-08 | Public SQL functions not hardened | P1 | ✅ | Migration 018: tenant-status joins, `SET search_path`, REVOKE/GRANT on the three SECURITY DEFINER functions |
| Admin 2FA | Admin panel relies on dev headers (FR-AUTH-007) | High | ✅ | Platform-admin tokens are refused without enrolled TOTP (403 TOTP_ENROLL_REQUIRED + scoped enroll token); seed admin removed, out-of-band provisioning with forced enrollment (DB-001/adm-01) |

### B. Order & money integrity (M-*)
| ID | Finding | Severity | Status | Fix |
|----|---------|----------|--------|-----|
| M-01 | Duplicate orders from checkout retries | P0 | ✅ | `checkout_idempotency` table (012) + claim/replay/complete seam in POS & storefront; 24 h sweep |
| M-04 | Unknown shipping zone silently free | P1 | ✅ | `ZONE_NOT_FOUND` 400 |
| M-05 | Loyalty double-spend race | P1 | ✅ | `pg_advisory_xact_lock` per `tenant:phone` on earn/redeem |
| M-13 | Payments not attached to invoices | P1 | ✅ | `attachInvoiceToPayments` after invoice creation |
| M-14 | Orders/customers lists unpaginated | High | ✅ | SQL `LIMIT/OFFSET` + `{data, meta}` envelope (API, public API, dashboard) |
| M-20 | COD collected amount not recorded/validated | High | ✅ | `cod-delivered` validates `COD_EXCEEDS_TOTAL` and persists `paid_paisa` |
| Billing bug | In-memory period math used ms | High | ✅ | `periodDays` computed correctly |
| M-10 | Errors not RFC 7807 | Med | ✅ | Global `ProblemFilter`: `application/problem+json` `{type,title,status,detail,code,instance}`; legacy `code/message` preserved |

### C. Workflows & consistency (H-*, L-*)
| ID | Finding | Severity | Status | Fix |
|----|---------|----------|--------|-----|
| H-01 | Amount discounts entered as paisa in UI | High | ✅ | Web + mobile submit `Rs × 100`; e2e proves paisa end-to-end |
| H-02 | Admin lifecycle was no-op fallback array | High | ✅ | DB-backed `loadShops/setStatus`; now via `admin_set_shop_status` SECURITY DEFINER (015) |
| H-03 | Storefront shop resolution not DB-backed | High | ✅ | `resolveShop` reads `tenants` (+ settings); fallback array only when no DB |
| H-04 | Support-session token unusable | High | ✅ | Real 15-min scoped JWT; e2e proves tenant access |
| H-05 | No catalog management UI for shops | High | ✅ | Dashboard Catalog tab: create product + variants, stock adjust, low-stock badges |
| L-09 | Idempotency rows grew unbounded | Med | ✅ | >24 h rows deleted on claim |
| BR-10 | No PIN gating on sensitive POS ops | P1 | ✅ | `POST /auth/pin/verify` → 5-min elevation token; discount-above-threshold gated (`PIN_REQUIRED`) |
| BR-12 | Returns/voids lacked PIN + permission | P1 | ✅ | Returns, invoice voids, and negative-stock overrides all require elevation tokens; audit-logged |
| FR-AUTH-003/004 | No staff management / RBAC | P1 | ✅ | `StaffModule` (invite/list/promote/remove, `staff_invite` OTP) + `OwnerGuard` on subscriptions, API keys, webhooks, staff mutations |
| FR-MKT-003 | Marketplace browse incomplete | Med | ✅ | Storefront search + city filter (SQL), shop directory, product deep links with scroll+highlight |
| H-06 | Admin panel lacked billing | Med | ✅ | Billing tab (plans + per-shop subscribe) + `POST /admin/shops/:shopId/subscribe` |

### E. Post-audit feature delivery (all live + e2e-covered)
| Item | Reference | Notes |
|------|-----------|-------|
| Returns portal | FR-ORD-008 | Return requests (create/approve/reject), refunds, restock, per-shop review queue; migration 017 |
| Customer accounts | FR-STF-006 | OTP sign-in, order history, returns list, address book (`PATCH /storefront/me/addresses`) |
| Low-stock alerts | FR-CAT-005 | Fired inside `adjustStock` for POS/checkout/manual/restock; dashboard KPI + top-20 list |
| Order notifications | — | `order_placed` SMS template sent on storefront checkout |
| Marketplace photo flow | FR-MKT-003 | Image URLs flow catalog → SQL search → storefront (S3 pipeline still pending) |
| Postgres outbox | Architecture §4 | Notifications + webhooks enqueue atomically with business writes; detached worker claims via SECURITY DEFINER funcs, one attempt per claim, retries via `next_attempt_at` backoff, 8-attempt cap (migrations 019–020) |
| Mobile hardening | — | Dev connection settings persisted (`shared_preferences`); Orders/Today re-fetch on tab activation (IndexedStack staleness fixed) |

### D. Infrastructure & verification
| Item | Status |
|------|--------|
| e2e suite (live API + PostgreSQL) | ✅ 99 checks, all sections 1–17 |
| CI | ✅ `build` job + `e2e` job (fresh Postgres 16, migrations 001–015, boot API, run suite) |
| Migration tooling | ✅ `scripts/migrate.ts` (`migrate`, `migrate:super`, `migrate:super-only`; `PG_SUPER_URL`) |
| Least-privilege proof | ✅ App role: `permission denied` on `UPDATE tenants`; SELECT works; admin lifecycle via SECURITY DEFINER |
| Marketplace SQL city filter | ✅ live: `city=Lahore` → filtered rows, unknown city → 0 |

---

## 3. Verification evidence (2026-10-01, extended 2026-10-02)

- `pnpm test:e2e` → **156 passed, 0 failed** across sections 1–24 (tenant isolation, atomic/idempotent checkout, BR-11 transitions, returns, billing, notifications, webhooks, admin lifecycle, support sessions, PIN elevation, RBAC, COD, pagination, least privilege, role surfaces, payment fences, loyalty locking, customer accounts, address book, outbox worker claim/delivery/status transitions).
- `pnpm -r lint` / `pnpm -r test` / `pnpm -r build` → all exit 0.
- Live probes: rate limiter 429 + `Retry-After`; RFC 7807 on 404/400/403; admin suspend → `TENANT_UNAVAILABLE` 403 → reactivate; marketplace city filter in SQL; PIN-gated returns/void/negative-stock (403 without token, success with token); customer JWT outside storefront surface → 403.
- Browser verification: storefront city-filtered search renders results; `?product=` deep link scrolls and highlights the target card; full COD checkout → tracking flow exercised live; all dashboard tabs and admin views verified with live data (re-run 2026-10-02 after the outbox shipped — storefront shop page, admin shops/MRR/audit, dashboard KPIs all live).
- Physical Android device (2026-10-02, adb reverse): full POS sale end-to-end (ORD-2026-000345/346), outbox worker flipping `sale_completed` to `sent`; URL persistence and tab-refresh fixes verified by force-stop/relaunch cycles.

---

## 4. Files touched by remediation (highlights)

- **Migrations:** `012_checkout_idempotency`, `013_least_privilege_grants`, `014_marketplace_city`, `015_admin_set_shop_status`, `016_staff_grants`, `017_return_requests`, `018_security_hardening` (all applied; 013–018 as superuser).
- **API:** `main.ts`, `app.module.ts`, `tenant.middleware.ts`, `problem.filter.ts`, `rate-limit.middleware.ts`, `owner.guard.ts`, `auth/*` (identity, PIN, OTP rate limits), `staff/*` (new), `pos/*`, `orders/*`, `catalog/*`, `shipping/*`, `billing/*`, `loyalty/*`, `storefront/*` (accounts, addresses, checkout notifications), `admin/*`, `integrations/webhooks`, `marketplace.controller`, `scripts/{e2e,migrate}.ts`.
- **Frontends:** web-dashboard (`CatalogScreen`, `CustomersScreen`, POS PIN flow, sidebar shell, `api.ts`), web-admin (Billing tab, KPI strips), web-storefront (search, deep links, redesigned home/shop/checkout/track/account), mobile (`api.dart`, `pos_screen.dart` PIN flow, new theme).
- **Ops/docs:** `.env(.example)`, `README.md`, `openapi.yaml`, `.github/workflows/ci.yml`, `mockups/` design system.

---

## 5. Remaining backlog (feature scope — no open audit findings)

| Item | Reference | Notes |
|------|-----------|-------|
| Admin 2FA | FR-AUTH-007 | ✅ Shipped: TOTP enforced at login (`TOTP_REQUIRED`/`TOTP_INVALID`); platform admins additionally require enrollment before any session token (TOTP_ENROLL_REQUIRED + scoped enroll token), enroll/disable/status/verify endpoints, dashboard Security tab with QR enrollment |
| Outbox → BullMQ workers | Architecture §4 | ✅ Shipped 2026-10-02 as Postgres-backed outbox (migrations 019–020); Redis/BullMQ remains an optional later replacement behind the same enqueue contract |
| Redis-backed rate limits | NFR-008 | In-memory limiter fine single-instance; swap at scale (needs Redis) |
| Payment gateway adapter | Open question 2 | Prepaid intentionally `PREPAID_UNAVAILABLE` |
| Courier API integrations | FR-SHP | Generic tracking fields ready (P2) |
| Marketplace product photos | FR-MKT-003 | ✅ Image URLs flow catalog → SQL marketplace search → storefront; S3 media pipeline still pending |
| Docs regeneration | `Database-Schema.md` | ✅ Migrations 012–016 + TOTP documented |

## 6. Phase 0 hardening summary (post-audit)

Four security-surface gaps were closed and regression-tested against the 154-check suite:

1. **Role surfaces** — route-prefix role enforcement in `TenantMiddleware` (customer vs api vs shop vs admin), with checks moved outside the jwt.verify try/catch (a ForbiddenException inside it was previously swallowed as 401).
2. **COD integrity** — force-delivery path requires `codFlag`; generic status transitions can no longer set `delivered`; collected amount validated and persisted.
3. **Payment fences** — prepaid and non-cash POS payments hard-gated behind `GATEWAY_PROVIDER` (`sandbox-capture`), preventing silent success without a real gateway.
4. **SQL + loyalty hardening** — migration 018 hardens the public SECURITY DEFINER functions; loyalty balance checks run inside the advisory lock.

## 7. UI/UX redesign delivery (2026-10-01)

- **Design system:** `mockups/` — `assets/design-tokens.css` + 10 page mockups + gallery (`index.html`) + `README.md`. Profile: Marketplace (P2P) — vibrant block-based flat design, micro-interactions, bento layouts. Palette: teal `#0e6f66`, marigold `#e8a33d`, rose `#e2556e`, warm sand `#f6f4ef`, ink `#161f2b`. Type: **Outfit** (display) + **Manrope** (UI).
- **Applied to:** web-storefront (Next.js — `globals.css`, all pages, next/font), web-dashboard and web-admin (dark ink sidebar shell, KPI strips, redesigned tables/badges), Flutter mobile (`ThemeData` + google_fonts).
- **Bugs found & fixed while applying:** admin plans table `NaN` (API returns camelCase); POS search crash (`{data:[…]}` envelope); stretched Syne replaced by Outfit.
- **Backup:** pre-redesign frontends preserved in `backups/2026-10-01_1712-pre-design/`.
- **Verification:** all dashboard tabs and admin views checked with live data; full storefront COD checkout → tracking flow exercised; `flutter test`, `flutter analyze`, Vite `tsc -b && vite build` ×2, and Next.js production build all green.

## 8. Async delivery (Postgres outbox) + mobile hardening (2026-10-02)

- **Postgres outbox worker** (migrations 019–020, `OutboxService`): notifications and webhooks are written to `outbox_events` in the same transaction as the business write that produced them, then claimed by a detached poll loop through SECURITY DEFINER functions (`outbox_claim_batch` FOR UPDATE SKIP LOCKED with an 8-attempt cap, `outbox_requeue_stale`, `outbox_mark_done/failed/retry`). Handlers run outside any ambient transaction (`runWithoutTx`) and perform ONE attempt per claim; failures re-queue with exponential backoff via `next_attempt_at`, so slow endpoints never block the queue. Redis/BullMQ can replace the poller later without touching the enqueue contract.
- **Mobile fixes found on-device:** (a) dev connection settings (API URL/tenant/user) now persist via `shared_preferences`; (b) Orders/Today tabs now re-fetch on activation instead of going stale inside the `IndexedStack`. Both verified on a physical device (force-stop/relaunch keeps the URL; a new sale appears in Orders without relaunch).

## 9. Recommendations

1. **Ship the current state** as the verified MVP baseline; all security and correctness gates are green.
2. Redis can be introduced later to swap the outbox poller for BullMQ and move rate limiting out of memory — no contract changes needed.
3. Add product-photo ingestion (S3 + image URLs) to complete the marketplace experience.
4. Rotate `JWT_SECRET` and set `PG_SUPER_URL` out of `.env` when moving beyond local development.
5. Keep the e2e suite as the regression gate — extend it with every new feature slice (as done in sections 1–24).
