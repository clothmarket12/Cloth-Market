# DECISIONS AND ASSUMPTIONS — ClothMarket Five-Cycle Audit & Remediation

Significant decisions with alternatives, selection rationale, risks and assumptions.

## Standing decisions carried in from the prior remediation program

| Decision | Alternatives | Selected | Why | Risks / Assumptions |
| --- | --- | --- | --- | --- |
| Tax model | gross vs net-of-discount | Net-of-discount everywhere | POS/storefront/dashboard parity; documented in API-Spec | Contract pinned by tier4 + financial suites |
| Negative stock | CHECK stock>=0 vs audited PIN override | Audited PIN-gated override (single writer pair; ledger row marked) | Legitimate POS sell-then-receive workflow | Guard centralized in typeorm-catalog adjustStock/adjustStocks |
| Refund periodization | sale period vs issue period | Issue period (credit note created_at) | Operational cash-flow view for COD reconciliation | Documented in API-Spec; regression-tested |
| OTP hash | salted SHA-256 vs keyed HMAC | Domain-separated HMAC keyed by JWT_SECRET, bound to phone+purpose | Offline crack resistance without a new secret | JWT_SECRET already boot-validated; 5-min challenge TTL absorbs rotation |
| Customer session | localStorage JWT vs httpOnly BFF cookie | httpOnly SameSite=Lax cookie via storefront BFF; checkout loyalty keeps a memory-only token | Removes the localStorage persistence finding without breaking cross-origin checkout authorization | BFF forwards XFF for per-IP rate buckets |
| CSP | enforced nonce CSP vs report-only + X-Frame-Options DENY | Report-Only CSP + DENY (nonce would break the ISR/static contract) | Keeps Phase-4 prerender contract | Enforcement promotion documented as deferred |
| e2e sharding | 4 parallel shards vs serial shards | Serial shards in CI (namespaces retained) | Migration-seeded demo tenant + platform admin are shared by design; parallel races proven | Shard envs (E2E_SHARD/E2E_TENANT_NS) preserved for local parallelism |
| DB least privilege | app role as superuser vs NOSUPERUSER membership role | clothmarket_app NOSUPERUSER + GRANT clothmarket TO clothmarket_app | Inherits the per-migration grant set; full 494-check suite proven green under it | Credentials set out-of-band in CI (never in SQL) |
| Crash reporting | full OTel/Sentry stack vs env-gated SDK wiring | Env-gated Sentry (API + Flutter), inert without SENTRY_DSN | No credentials in-repo; alerts are an ops runbook step | Zero behavior change when unset (unit-verified) |
| Backups | in-repo automation vs provider-managed | pg-backup/pg-restore scripts + weekly restore drill; provider PITR documented as owner action | Infra-independent and continuously proven | Offsite bucket opt-in hook |

## Cycle-1 decisions

(entries appended as batches complete)
