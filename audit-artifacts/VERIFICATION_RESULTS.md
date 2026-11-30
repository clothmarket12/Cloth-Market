# VERIFICATION RESULTS — ClothMarket Five-Cycle Audit & Remediation

Verification evidence per cycle and per batch. Only tests actually run are recorded.

## Baseline (pre-Cycle-1, at commit 69dc330)

| Suite | Result |
| --- | --- |
| api unit (`NODE_ENV=test pnpm test`) | 269 suites pass |
| api lint + lint:scripts | pass |
| contract | 164 pass |
| openapi | 206 pass (155 routes) |
| financial | 16 pass |
| challenger | 83 pass |
| concurrency (E2E_ALLOW_LOCAL_DB=1) | 5 pass |
| repo-parity TypeORM (E2E_ALLOW_LOCAL_DB=1) | 14 pass |
| e2e (E2E_CLEAN_OTP=1, fresh scratch DB, 4 serial shards) | 494 pass; shards 147/173/148/146 |
| prod-auth | 28 pass |
| storefront vitest / build / prerender | 49 pass / ok / ok |
| dashboard vitest | 154 pass |
| admin vitest / build | 34 pass / ok |
| mobile analyze / test | clean / 90 pass |
| e2e harness (`node --test`) | 18 pass |
| deps:check / check:env | pass (92 keys) |
| coverage ratchet | pass |
| file budgets | 17/17 pass |
| CI (master, run 46323041620) | build, clean-checkout-smoke, e2e, browser-e2e (tiers 1-4), mobile: all green |
| workflow-lint (actionlint+zizmor) / security (audit+gitleaks) | green / green |
| CodeQL | FAIL — repo settings prerequisite (Code Scanning not enabled); owner action |

## CYCLE 1

(entries appended as batches complete)
