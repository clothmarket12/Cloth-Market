# ClothHub · Platform Admin Console (web-admin)

Platform-admin console (JWT + OTP + TOTP sign-in) for shop lifecycle, billing,
outbox, users, reports, ops and settings — and the in-console shop workspace
(products/orders/invoices/customers counts, owner contact, settings, audited
support sessions). See docs/SRS-ClothMarket.md FR-ADM-001..009.

## Run (dev)

    pnpm --filter @clothmarket/web-admin dev   # http://localhost:3002

## Environment (build-time, Vite)

| Variable | Default | Purpose |
| --- | --- | --- |
| VITE_API_URL | http://localhost:3000/api/v1 | API base for every console request |
| VITE_DASHBOARD_URL | http://localhost:3003 | Target of the shop-workspace "Open Shop Dashboard" support deep link |

Set both for any non-local deployment (build with `pnpm build`, serve dist/ statically).

## Support deep links (adm-06)

Workspace deep links open the shop dashboard as
`{VITE_DASHBOARD_URL}/?support_code=<one-time code>&shop=<slug>&tab=<tab>`.
Each click mints (and audits) a fresh single-use code via
POST /admin/shops/{id}/support-session; the dashboard exchanges it for a
15-minute read-only scoped token at POST /admin/support-session/exchange.
The scoped token never appears in the console DOM.

## Language policy (recorded decision — SYS5-ADM-004; accepted limitation AUD-C1-035)

The platform-admin console is **English-only by accepted decision**. Unlike
the shop dashboard, storefront and mobile app (which ship en/ur dictionaries
with RTL switching), web-admin is an internal, single-operator tool: its sole
audience is the platform owner, and no Urdu-speaking operator is currently in
scope. There is no i18n layer here — strings are written in English at the
call site.

This is a recorded limitation, not an oversight. If a second operator locale
is ever required, adopt the dashboard's pattern: extract strings into
`en.ts` + `ur.ts` with a compile-time `MessageKey` union, wire an
`I18nProvider` and `dir="rtl"` switching. Until then, new strings stay English
and must not be machine-translated piecemeal.

## Tests

    pnpm --filter @clothmarket/web-admin test   # vitest + jsdom
