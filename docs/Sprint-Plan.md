# Sprint Plan — ClothMarket Phase 1

**Sources:** docs/Product-Backlog.md (91 P1 stories), docs/MVP-Scope.md (milestones M1–M5). Sizing model: S=2, M=5, L=8 story points (as annotated in the backlog).

## 1. Assumptions

| Item | Value |
| --- | --- |
| Team | 3 backend/full-stack developers, 1 designer (shared), QA at 50% |
| Sprint length | 2 weeks |
| Velocity | ~24 points/sprint (3 devs × 8 pts) — adjust after sprint 2 with real data |
| Scope | P1 (MVP) only; P2/P3 backlogs remain as listed in Product-Backlog.md |

## 2. Backlog totals (computed from the actual backlog)

| Metric | Value |
| --- | --- |
| P1 stories | **91** (82 Must, 9 Should) |
| Total points | **410** (Must: 386) |
| Size mix | 50 M · 28 S · 13 L |

## 3. Milestone sizing

| Milestone | Epics | Points | Sprints @24 |
| --- | --- | --- | --- |
| M1 — Foundations | E17 (18) + E2 (21) + E1 (34) + E16 (7) | 80 | 4 |
| M2 — Catalog & barcodes | E3 (20) + E4 (29) + E5 (16) | 65 | 3 |
| M3 — POS & invoices | E6 (43) + E7 (14) | 57 | 3 |
| M4 — Storefront & orders | E8 (42) + E9 (33) + E10 (27) + E11 (7) + E12 (12) + E13 (18) | 139 | 6 |
| M5 — Billing, admin, mobile | E14 (45) + E15 (24) | 69 | 3 |
| **Total** | | **410** | **~19 sprints ≈ 9 months** |

MVP (Must-only, 386 pts) ≈ 16 sprints ≈ 8 months.

## 4. Sprint-by-sprint plan (suggested)

| Sprint | Contents (epic ranges) | Exit gate |
| --- | --- | --- |
| 1 | E17 foundations (CI, audit sink, isolation tests) + CM-009 OTP | App deploys to staging; audit works |
| 2 | E2 remainder (staff, PIN, RBAC, 2FA) + CM-001/002 tenancy + plans | Cross-tenant tests green |
| 3 | E1 trial/dunning/suspension + CM-015/016 onboarding wizard + approval | Shop onboardable end-to-end |
| 4 | CM-017/018 storefront + CM-019 categories + CM-026/027/029 scan lookup | Public shop page live |
| 5 | E4 catalog core (products, variants, ledger, search, CSV) | **M2 gate** |
| 6 | E5 label printing + CM-031/034/038 POS cart/holds | Label prints; cart builds |
| 7 | CM-032/033/035/037 discounts, payments, atomic checkout, Z-report | A sale completes atomically |
| 8 | CM-036 returns + E7 invoices (document, share, void) | **M3 gate** |
| 9 | CM-044/045/046/047 order rules + E11 customers | Orders + customers tracked |
| 10 | CM-048–051 zones/fulfillment/COD/pickup + CM-052 gateway adapter | Gateway contract required here |
| 11 | E9 payments (status, refunds, commission, statements) | Reconciliation works |
| 12 | E10 storefront pages/cart/account + E12 notifications | Storefront browsable |
| 13 | CM-061/062 checkout + tracking + E13 reports | **M4 gate** |
| 14 | CM-071–075 admin (analytics, shops, support, plans, users) | Admin manages shops |
| 15 | CM-076–080 disputes/moderation/settings/audit UI | **M5 gate (web)** |
| 16 | E15 mobile core (CM-081–083) + E16 localization | Apps run on devices |
| 17–19 | CM-084–086 mobile remainder + Should-stories buffer + hardening | **P1 release candidate** |

## 5. Current dev-demo coverage (built & verified in this session)

The working demo (API + 3 web apps) already covers a large share of the backlog:

| Epic | Demo coverage | Missing pieces |
| --- | --- | --- |
| E1 Tenancy & Subscriptions | ~50% — tenant isolation, plan catalogue, subscribe/cancel/upgrade (DB) | Trial countdown, dunning schedule, limits enforcement |
| E2 Identity & Access | ~50% — OTP + JWT + RBAC + audit | Staff invitations, 2FA, password policy, PIN enforcement |
| E3 Onboarding & Storefront | ~60% — slug storefront, branding fields, settings | KYC wizard, approval workflow UI |
| E4 Catalog & Inventory | ~85% — products, variants, stock ledger, low stock, search (DB + RLS) | CSV import, category management |
| E5 Barcodes & Labels | ~55% — scan lookup, unknown-code flow, barcode model | Label rendering/printing |
| E6 POS | ~80% — cart, discount, cash payments, holds, atomic checkout, returns, Z-report | Quick keys, gateway payments at POS |
| E7 Invoices | ~60% — invoice documents, numbering, void, credit notes | PDF export, WhatsApp/SMS sharing, QR |
| E8 Orders & Fulfillment | ~55% — status model, transitions, cancellation | Delivery zones, courier booking, COD reconciliation, pickup |
| E9 Payments & Payouts | ~40% — refunds, commission config | Gateway integration, webhooks, statements |
| E10 Customer Storefront | ~85% — pages, search, cart, COD/prepaid checkout, tracking | Server cart, reviews |
| E11 Customer Management | ~85% — list, search, merge, quick-add at POS, history from every order | CSV import, broadcasts |
| E12 Notifications | 0% | All channels + templates |
| E13 Reports | ~75% — KPIs, sales report | Admin analytics, CSV/PDF export |
| E14 Admin Panel | ~55% — shops, lifecycle, plans, support sessions, audit | Users, disputes, moderation, settings UI |
| E15 Mobile Apps | ~5% — API-compatible | The actual Android/iOS apps |
| E16 Localization | ~50% — PKR formatting | Urdu + RTL |
| E17 Platform Foundations | ~75% — audit, atomic transactions, CI | Full isolation test suite, observability dashboards |

**Remaining effort: ≈ 230 points ≈ 9–10 sprints** on top of the demo (the 17–19 sprint plan collapses because a large share of M1–M4 already exists).

## 6. Critical path & risks

1. **Payment gateway contract (Sprint 10)** — blocks E9; adapter seam already exists so development can proceed with a mock.
2. **Mobile apps (Sprint 16+)** — Flutter confirmed in Architecture.md §14; camera scanning + Bluetooth printing are the risky bits — spike in Sprint 15.
3. **Courier APIs (P2)** — manual tracking keeps M4 unblocked.
4. **Velocity calibration** — re-estimate after sprint 2; 24 pts/sprint is an assumption.

## 7. Tracking

- Burn stories in docs/Product-Backlog.md by marking status (Backlog → In Sprint → Done) and keep this file's totals updated.
- Each sprint's exit gate maps to the milestone criteria in docs/MVP-Scope.md §5.
