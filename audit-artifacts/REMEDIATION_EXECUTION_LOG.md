# REMEDIATION EXECUTION LOG — ClothMarket Five-Cycle Audit & Remediation

Records every implementation batch with evidence. Logs only actual work.

## Pre-cycle context (before Cycle 1)

The platform completed a prior full audit-and-remediation program (224 findings: 2C/34H/124M/64L) across Phases 0-6, all committed to `master` and verified: API unit 269 suites, contract 164, openapi 206, financial 16, challenger 83, e2e 494 (4 serial shards under the least-privilege app role), browser tiers 1-4, prod-auth 28, concurrency 5, repo-parity 14+14, coverage ratchet, file budgets, deps:check, check:env, actionlint/zizmor, gitleaks. Master CI fully green (run 46323041620); CodeQL red only because GitHub Code Scanning is not enabled in repo settings (owner action, documented).

## CYCLE 1

### Cycle 1 — Environment / preflight

- Shared physical mobile device: **Blocked (protocol)**, not an implementation batch. Evidence: `shared-device-lock.py doctor` → host DESKTOP-7UDIJHB, lock dir `C:\Users\myyou\.local\share\shared-mobile-device`, st_dev=685593060 st_ino=2814749768698285, msvcrt byte-range locking available; `status` → AVAILABLE; ADB **not found** on this host. Cross-session contention test and the other sessions' doctor parity cannot be verified from this session, and ADB is absent, so no device operation was attempted (per kit rules). Mobile verification is device-independent: `flutter analyze` + `flutter test` (host-side). Recorded as blocked; no impact on remaining cycles.

### Cycle 1 — Batch 1 (Phase 0: the single High finding)

- **AUD-C1-012** (High, Confirmed): checkout failure handlers released the idempotency claim unconditionally; a concurrent same-key/different-payload duplicate deleted the OTHER checkout's completed claim, letting a replay of the original payload mint a duplicate order. Changed: `pos.service.ts` + `storefront.service.ts` now track claim ownership (`ownedClaim`) and release only owned claims. Tests: new concurrency check (rejected reuse → claim survives → original-payload replay returns the original order, one order row, one claim row). Verified: api lint + lint:scripts, unit 269, concurrency 6/6 against the live API. Committed `1285dd9`, pushed.

### Cycle 1 — Batch 2 (Phase 1/2/5: Medium findings, four parallel implementation agents + orchestrator testing batch)

- Storefront agent (a0c4bb30487b50eb2) — AUD-C1-001 (release.yml tar `public` token removed), AUD-C1-003 (turbopack.root absolute via path.resolve), AUD-C1-016 (sms.gateway_url documented as reserved/unconsumed, env precedence; comments/docs only — `reserved:true` would break existing unit/e2e assertions), AUD-C1-018 (badge contrast tokens: warn 5.24:1, ok 6.08:1, err 5.43:1, info 7.04:1, rose 5.49:1), AUD-C1-017 (BFF `/account/reports` route + createContentReport cookie-backed + anonymous retry + dead getStoredCustomerToken removed), AUD-C1-019 (CLIENT_FETCH_TIMEOUT_MS=5000 helpers composed with caller signals across all client fetches; timeout errors map to existing localized keys). Verified: storefront lint, vitest 55 (was 49), build (579 static pages), prerender, e2e lint.
- Mobile agent (aae8ae95d55d4a04a) — AUD-C1-027 (getBytes session-expiry notify), AUD-C1-028 (POS search no longer clobbers the cs-08 cache union), AUD-C1-029 (posReturn Idempotency-Key per dialog, reused across PIN retries), AUD-C1-030 (dead-letter Modify Items capped at paid cash; stricter per-increment guard + save reject), AUD-C1-031 (offline queue per-row salvage + corrupt-save key + l10n banner en/ur). Verified: flutter analyze clean, 98 tests (was 90).
- Orchestrator testing batch — AUD-C1-048 (coverage ratchet now floors ALL 16 API modules; c8 `--all --include src/**`; new first specs unit-staff.spec.ts + unit-public-api.spec.ts imported into the runner), AUD-C1-051 (ProblemFilter 5xx logs via logJson with query-stripped URLs), AUD-C1-052 (file-budgets gate fails on missing budgeted paths; allowMissing escape hatch; negative self-test), AUD-C1-053 (actionlint installed via sha256-verified tarball, hash from the v1.7.12 checksums file), AUD-C1-054 (restore-drill boots the API as clothmarket_app, password set out-of-band), AUD-C1-055 (CI_RESULTS_DIR failure dumps in check.ts + e2e.ts + upload-artifact step in the e2e job), AUD-C1-056 (recursive logJson redaction + email key). AUD-C1-049/050 recorded Not Verified (owner credentials/GitHub-side verification).
- Consoles agent (aa35697a997cf58f9) — AUD-C1-036 (typed settings Save disabled for empty/unchanged drafts; clears stay behind Reset), AUD-C1-037 (POS/Orders/Returns mutation controls hidden for scoped support sessions; DEVIATION accepted: gated on `scoped` rather than canMutate because POS/fulfil/return mutations are intentionally NOT OwnerGuard server-side and staff must keep them — regression test pins staff behavior), AUD-C1-038 (web-admin 20s request timeout with one GET retry; refresh + logout bounded too; RequestTimeoutError mapped), AUD-C1-035 (admin English-only documented as an explicit accepted limitation in README + code comment). Verified: dashboard 158 tests (was 154) + build; admin 39 tests (was 34) + build; lints clean (pre-existing warnings only).
- Still running: API agent (AUD-C1-013 voidInvoice locked read, AUD-C1-004 TOTP lockout).

(entries appended as batches complete)
