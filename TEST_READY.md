# E2E Test Suite Ready

## Test Runner
- Command: `npm --prefix apps/api run test:e2e`
- Expected: all tests pass with exit code 0

## Coverage Summary
| Tier | Count | Description |
|------|------:|-------------|
| 1. Feature Coverage | 115 | Core domain APIs, authentication, POS, catalog, orders, returns, shipping, customers |
| 2. Boundary & Corner | 45 | Limits, negative stock overrides, cooldown windows, brute-force locks, SSRF IPs |
| 3. Cross-Feature | 36 | CRM spend reversals, loyalty clawbacks, payment refunds, staff Z-reports |
| 4. Real-World Application & Hardening | 30 | Section 29 Pass-5 platform hardening, outbox retry RPC, presigned media, mobile parity |
| **Total** | **226** | 100% Pass Rate |

## Test Suites Verification
| Suite | Scope | Command | Passed / Total |
|---|---|---|---|
| E2E Integration Suite | End-to-end platform workflows (Sections 1–29) | `npm --prefix apps/api run test:e2e` | 226 / 226 |
| Security Challenger | Security, RLS, auth elevation, rate limits | `npm --prefix apps/api run test:challenger` | 58 / 58 |
| Financial Challenger | Ledger, refunds, void math, tax consistency | `npm --prefix apps/api run test:financial` | 14 / 14 |
| Backend Unit Tests | Domain services & core logic | `npm --prefix apps/api test` | 5 / 5 suites |
| Mobile Flutter Tests | Screens, widgets, offline queue, dialogs | `cd apps/mobile && flutter test` | 21 / 21 |
| Monorepo Lint | Static analysis across monorepo | `npm run lint` | 0 errors, 0 warnings |
