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

## Cycle 1 decisions (2026-11-30)

- **AUD-C1-037** (read-only support sessions): gate on the `scoped` claim, NOT `canMutate`. POS checkout, order fulfil/status and return approval are intentionally not OwnerGuard server-side and SRS grants staff those operations; `canMutate = isOwner && !scoped` would have disabled cashier staff. `scoped` is the precise support-session marker (support tokens are role owner + scoped:true). Regression test pins staff behavior.
- **AUD-C1-022**: `--danger`/`--success` were left at their post-C1-018 values (already ≥4.5:1); the finding's stale evidence values (#d64545/#1f9d55) would have LOWERED contrast. Only `--muted` needed darkening (#616a76 → 4.99:1).
- **AUD-C1-016** (sms.gateway_url): documented as write-only/reserved with env precedence (comments + docs) rather than setting `reserved:true`, which existing unit (unit.spec.ts:2121) and e2e assertions depend on. Accepted limitation, recorded.
- **AUD-C1-035** (admin i18n): English-only accepted for the internal platform-owner console; upgrade path documented in README (dashboard Messages/MessageKey + en/ur + RTL).
- **AUD-C1-030** (dead-letter cash cap): stricter guard than the recommendation (per-increment `computedTotal + unitPrice <= paid`) because the literal check still allowed a single high-priced item to leap the cap.
- **AUD-C1-006** (webhook pinning): registration now REQUIRES DNS resolution (400 WEBHOOK_URL_BLOCKED on failure) — a deliberate availability trade for eliminating the second-resolution TOCTOU; production is https-only; dev loopback keeps the injectable fetch seam.
- **AUD-C1-004** (TOTP lockout): `consume` moved after the platform-admin gate so the pending-secret branch's failed-attempt increment is effective; enroll-required branch retains an explicit consume. Correct OTP+TOTP still verifies after 1-2 TOTP failures (peekVerify doesn't increment on a match).
- **AUD-C1-002** (strict TS): error wave fixed honestly (i18n Messages index, test-only closure cast, workspace narrowing) — no `as any`.
- **AUD-C1-048** (ratchet): c8 now runs with `--all --include src/**`, so the 16-module floors are computed over ALL source (absolute percentages dropped vs. the old loaded-only numbers; floors are enforced at the new values and can only rise).

## Owner-verify items (GitHub-side, not verifiable from the working tree)

These two findings live only in GitHub's authenticated state, so no code change
can close them; they require the owner's session. Record the outcome in each
`Outcome` field when the check is performed.

### AUD-C1-049 — remote repo reachability + owner credentials (Medium)

- **Status:** UNVERIFIABLE from the working tree (remote/credential state is
  GitHub-side, not repo state).
- **Manual steps:**
  1. Run `git remote -v` and confirm the remote is
     `https://github.com/clothmarket12/Cloth-Market.git`.
  2. Open the repo on GitHub and confirm it is reachable (not deleted, renamed,
     or made private-and-inaccessible) and that the owner account still holds
     owner/admin access under Settings → Collaborators and teams.
  3. Confirm an authenticated fetch succeeds (`git fetch origin`) with the
     owner's credentials, and record the outcome here.
- **Outcome:** Pending owner verification.

### AUD-C1-050 — restore-drill run history (Low)

- **Status:** UNVERIFIABLE from the working tree (the drill runs only as a
  scheduled GitHub Actions cron — `restore-drill.yml` cron `0 3 * * 0` plus
  `workflow_dispatch` — with no in-repo run record).
- **Manual steps:**
  1. GitHub → Actions → select the `restore-drill` workflow.
  2. Confirm scheduled runs have executed recently (weekly) and the latest run
     is green; record the last successful drill date here.
  3. (Optional) trigger `Run workflow` once to prove `workflow_dispatch` works,
     or add an in-repo run log/artifact so the drill becomes verifiable from
     source instead of only from Actions history.
- **Outcome:** Pending owner verification.
