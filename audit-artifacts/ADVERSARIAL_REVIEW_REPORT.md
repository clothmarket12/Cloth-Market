# Adversarial Review of All Fixed Findings

**Date:** 2026-12-02 · **Reviewed HEAD:** b27096a (master) · **Scope:** 298 distinct findings (157 five-cycle + 93 system audit + 48 v2 audit)

Ten read-only verifier agents re-located every fix in the current tree and attacked it across correctness, edge cases, concurrency, regressions and test coverage. One synthesis pass ranked the surviving refutations. Nothing was modified during the review.

## Overall verdict

| Verdict | Count |
|---|---|
| CONFIRMED_FIXED | 282 |
| PARTIAL | 13 |
| REFUTED | 1 |
| REGRESSED | 0 |
| UNVERIFIABLE | 2 |
| **Total** | **298** |

**282 of 298 fixes (94.6%) survive adversarial attack. 0 regressions.** 16 findings did not survive cleanly: 1 refuted, 13 partial, 2 unverifiable.

## Per-group counts

| Group | Findings | Fixed | Partial | Refuted | Regressed | Unverifiable |
|---|---|---|---|---|---|---|
| g1 (audit-artifacts/final-findings.json) | 56 | 53 | 1 | 0 | 0 | 2 |
| g2 (audit-artifacts/final-findings.json) | 33 | 33 | 0 | 0 | 0 | 0 |
| g3 (audit-artifacts/final-findings.json) | 30 | 29 | 1 | 0 | 0 | 0 |
| g4 (audit-artifacts/final-findings.json) | 30 | 30 | 0 | 0 | 0 | 0 |
| g5 (audit-artifacts/final-findings.json) | 30 | 27 | 3 | 0 | 0 | 0 |
| g6 (audit-artifacts/system-findings.json) | 27 | 26 | 1 | 0 | 0 | 0 |
| g7 (audit-artifacts/system-findings.json) | 25 | 24 | 1 | 0 | 0 | 0 |
| g8 (audit-artifacts/system-findings.json) | 26 | 24 | 2 | 0 | 0 | 0 |
| g9 (audit-artifacts/system-findings-v2.json) | 17 | 15 | 1 | 1 | 0 | 0 |
| g10 (audit-artifacts/system-findings-v2.json) | 24 | 21 | 3 | 0 | 0 | 0 |

## Top surviving refutations (ranked)

### SYS-MOB-002 — High

The release APK's network_security_config.xml permits cleartext only for loopback/emulator hosts (localhost, 127.0.0.1, 10.0.2.2, 10.0.3.2), yet the login screen still advertises http://<lanIp>:3000 and the Dart guard api.dart:92 (isPrivateLanHost passes 10/8, 192.168/16, 172.16/12) accepts those hosts — so the OS blocks a real self-hosted LAN shop IP before the request leaves the device. The named deployment model (release APK -> self-hosted LAN shop over HTTP) still fails out-of-the-box; the operator must hand-edit the NSC XML and rebuild per shop IP.

**Recommendation:** Reconcile policy with UI: either ship a release network-security config that permits the documented private-LAN ranges (or a configurable base-config override), or make the login screen and Dart guard reject non-permitted hosts with a clear error. Ensure dev_login.dart only advertises what the release build will actually allow.

### AUD-C1-016 — Medium

sms.gateway_url was relabeled 'Reserved ... not consumed yet' and masked on read, but the second half of the recommendation was skipped: no `reserved:true`, so SettingsTab.tsx:164 still renders it writable and PATCH /shop/settings still accepts and stores it. The stored value still has zero consumers (runtime-env.ts reads only env). 'Admin sets a value -> silent no-op' persists, now only labeled rather than prevented.

**Recommendation:** Add `reserved: true` to the sms.gateway_url setting definition so the admin hides it via the existing `!s.reserved` gate, and make PATCH /shop/settings reject or no-op writes to reserved keys.

### SYS-DEP-003 — Medium

Release-build gate, APK artifact and signing story are fixed, but the SBOM sub-item was not: release.yml:288 still runs `syft dir:. --exclude './.git/**'` with no pubspec.lock input and no Dart cataloger, so the mobile dependency graph remains invisible to the supply-chain record.

**Recommendation:** Point the SBOM step at apps/mobile/pubspec.lock and enable a Dart/Flutter cataloger (or generate a lockfile-based SPDX for the mobile app) so mobile dependencies appear in release/sbom.spdx.json.

### SYS-TST-011 — Medium

Only the Dart-side golden fixture/pinning test landed. No API-side suite POSTs the serialized payload to a live ephemeral checkout: the fixture's only consumer is apps/mobile/test/offline_checkout_payload_golden_test.dart, apps/api has no reference to it, and apps/mobile has no integration_test/. A field-shape drift on the API side (e.g. renaming a SingleCheckoutDto field) still passes every API gate.

**Recommendation:** Add an API-side contract test (apps/api or tests/e2e) that seeds var-1/var-2 and POSTs the committed offline_checkout_replay_payload fixture to a live ephemeral checkout, asserting acceptance — and remove the unbacked SYS2-TST-006 comment in the Dart test claiming that suite exists.

### SYS2-TST-006 — Medium

The API-side half is still absent: grep for offline_checkout_replay_payload/'flutter-pos'/'replay_payload' across apps/api and tests/e2e returns nothing, and the golden test's header falsely claims 'the API-side contract suite POSTs this exact file'. A SingleCheckoutDto field rename still passes every API gate, so cross-language drift remains only half closed.

**Recommendation:** Implement the actual API-side replay suite, or delete the false claim and record the half-close as an accepted owner decision. One API-side contract test closes both SYS-TST-011 and SYS2-TST-006.

### SYS2-ADM-003 — Low

The release gate was never extended to the dashboard origin. release.yml:96-113 still hardcodes the needle 'http://localhost:3000/api/v1' inside check_bundle and invokes it only for PROD_NEXT_API_BASE/PROD_VITE_API_URL; support-session.ts:5 still bakes DASHBOARD_ORIGIN = VITE_DASHBOARD_URL ?? 'http://localhost:3003'. A production tag with VITE_API_URL set but VITE_DASHBOARD_URL unset still ships localhost:3003 links with no gate to catch it — the exact failure the finding named (fix refuted).

**Recommendation:** Extend the release.yml bundle check to grep for 'http://localhost:3003' and fail the build whenever VITE_DASHBOARD_URL would fall back to localhost, alongside the existing localhost:3000 gate.

### AUD-C3-014 — Low

The idempotency header is now sent, but the key is minted per invocation (crypto.randomUUID at CatalogScreen.tsx:238), so a lost response after a server commit followed by a re-click generates a fresh key and the server applies the delta twice. Key reuse only happens in the PIN-reprompt loop, which fires only on PIN_REQUIRED/STOCK_INSUFFICIENT — both thrown before anything is committed — so the loop never actually replays a committed adjustment.

**Recommendation:** Mint the idempotency key once per cart/adjustment attempt (or per open dialog) and reuse it across retries after ambiguous outcomes, matching the mobile dialog's per-dialog key lifecycle.

### SYS-MOB-005 — Low

Mobile now holds abandoned carts, but that only relabels 'open' rows to 'held'; the rows still accumulate unbounded because CartPrunerService (cart-pruner.service.ts:22) stays gated on CART_PRUNE_ENABLED, still `false` in .env.production.example:184, and the claimed owner-checklist step is absent from docs/Deployment-Runbook.md. The retention pass only deletes terminal completed/expired rows, never held ones.

**Recommendation:** Flip CART_PRUNE_ENABLED to a safe default in the production env example (or wire the pruner on), ensure held carts are actually expired by the pruner, and add an explicit runbook/checklist step to enable cart pruning on deploy.

### SYS-ADM-008 — Low

t3-admin grew from 3 to 6 tests, but the five weightiest recommended flows — dispute-remedy refund, content ban suspending the shop, user block + blocked-login, audit CSV export, and the cross-origin support deep link — still have no browser coverage; the spec's own header concedes they remain vitest/API-suite-only and are recorded as follow-up.

**Recommendation:** Add seeded tier-3 e2e coverage for at least the refund, content-ban and audit-CSV flows, or record the deferral as an accepted owner decision in DECISIONS_AND_ASSUMPTIONS.md rather than an execution-log follow-up.

### SYS-UX-014 — Low

Mobile POS tax line now resolves the real applied rate, but the web-dashboard half is unfixed: en.ts:130 'pos.taxLine': 'Tax (17% GST): +{amount}' and ur.ts:131 still hardcode 17%, rendered unchanged by PosScreen.tsx:643. A tenant with a 0%/18% rate still sees a dashboard tax line claiming 17% while being charged the real rate.

**Recommendation:** Replace the hardcoded 17% with the resolved applied rate (or a neutral 'Tax' label) in both en.ts and ur.ts, mirroring the mobile fix in pos_screen.dart.

### SYS-UX-016 — Low

The 001-071->074 drift was bumped, but only to a new hardcoded number, not the version-agnostic form or drift-check the recommendation required. Ledger now ends at 081 while PROJECT.md:78 still says '001..078' and Deployment-Runbook.md:102 still says '(ledger currently at 078)'. The same prose-drift class has resurfaced (078 vs 081).

**Recommendation:** Replace hardcoded ledger numbers with a schema_migrations reference and add a CI grep asserting the highest migration number equals every documented count; fix the 078->081 prose now.

### SYS2-ADM-004 — Low

Only the billing/subscription slice landed (t3-admin.spec.ts:319 adds a billing lifecycle test). The remaining recommended specs — dispute-remedy refund, content ban, user block, CSV export, and the admin-side support-session deep link — are absent, and the gap is recorded only as an execution-log follow-up, not an accepted owner decision.

**Recommendation:** Add the missing tier-3 specs or record the deferral as an accepted decision in DECISIONS_AND_ASSUMPTIONS.md; otherwise re-open this finding rather than counting it partially closed.

### SYS2-UX-001 — Low

Docs drift again: migrations now run to 081 (docs/README.md:32 is correct), but PROJECT.md:78 still says '001..078' and Deployment-Runbook.md:102 still says 'ledger currently at 078'. The durable schema_migrations reference was never applied, only a 074->078 bump.

**Recommendation:** Apply the same durable fix as SYS-UX-016: single-source the ledger range from schema_migrations and add a CI doc-consistency check; correct the 078->081 prose now.

### SYS2-UX-003 — Low

Suite-count docs disagree with each other and reality: docs/README.md:60/70-73 still says 175/49/144/34, TEST_READY.md says 339/121/192/71, Release-Notes.md:41 says 339 but :48-50 still says dashboard 180/admin 57/storefront 100, and Runbook:259-260 says e2e(290)/challenger(59)/financial(14)/prod-auth(10). Only TEST_READY and one Release-Notes line were aligned.

**Recommendation:** Single-source suite counts (generate from test runners or one canonical doc) and add a CI doc-consistency check that fails on stale counts instead of relying on manual re-bumping.

### AUD-C1-049 — Medium

GitHub-side environment item: concerns remote repo reachability, owner credentials (git remote = https://github.com/clothmarket12/Cloth-Market.git) and GitHub run history — none verifiable from the working tree; no code change is possible.

**Recommendation:** Owner to verify on GitHub: confirm the remote repo is reachable and owner credentials are valid, then record the outcome and update cycleStatus accordingly (verifiable only via GitHub, not the repo).

### AUD-C1-050 — Low

restore-drill execution history lives only in GitHub Actions run records (restore-drill.yml:7-11 cron '0 3 * * 0' + workflow_dispatch); no in-repo run record exists, so the drill cannot be confirmed from the working tree.

**Recommendation:** Owner to confirm the scheduled restore drill has actually run in GitHub Actions and record the last successful drill date, or add an in-repo run log/artifact so the drill is verifiable from source.

## Overall recommendations

- Close the only surviving High (SYS-MOB-002): align the release network-security policy with the advertised self-hosted LAN-over-HTTP flow (or gate the login screen/Dart guard to permitted hosts) so the release APK works out-of-the-box against a private LAN shop.
- Finish the two half-closed contract gaps together: (a) AUD-C3-014 per-cart idempotency-key reuse across retries, and (b) SYS-TST-011/SYS2-TST-006 — implement the actual API-side contract test that POSTs the golden offline_checkout_replay_payload fixture to a live ephemeral checkout (one suite closes both).
- Add the missing tier-3 e2e coverage (SYS-ADM-008 / SYS2-ADM-004): dispute-remedy refund, content ban, user block + blocked-login, audit CSV export, and support-session deep link — or record the deferral as an accepted decision in DECISIONS_AND_ASSUMPTIONS.md.
- Finish the release-gate fix for the dashboard origin (SYS2-ADM-003): extend check_bundle in release.yml to reject the localhost:3003 fallback when VITE_DASHBOARD_URL is unset, mirroring the existing localhost:3000 gate.
- Replace manual number-bumping with durable, CI-enforced doc consistency (SYS-UX-016 / SYS2-UX-001 / SYS2-UX-003): single-source the migration ledger and suite counts from runners/schema_migrations and add a drift check that fails stale prose.
- Apply the three small contained follow-ups: AUD-C1-016 (reserved:true on sms.gateway_url + reject writes), SYS-DEP-003 (Dart/Flutter SBOM input via pubspec.lock + cataloger), SYS-UX-014 (dashboard POS tax label resolves the real rate).
- Resolve the unbounded-pos_carts residual (SYS-MOB-005): enable CART_PRUNE_ENABLED by default for production and add an owner-checklist/runbook step so held carts are actually expired.
- Owner to verify the two GitHub-side/external items from source-unverifiable findings: AUD-C1-049 (remote reachability + owner credentials) and AUD-C1-050 (restore-drill run history), and record the outcomes.

## Machine-readable data

Full per-finding verdicts + refutations: `audit-artifacts/ADVERSARIAL_REVIEW_RESULTS.json`