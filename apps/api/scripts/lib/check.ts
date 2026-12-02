// qa-08 (6.10): shared unit-spec harness, extracted from scripts/unit.spec.ts
// so per-module spec files can register checks into the single runner
// (`pnpm test`) without re-implementing the counter/summary/exit-code logic.

import { recordFailure } from './failure-dump';

/** A check registration function (the unit runner's `check`). */
export type UnitCheck = (name: string, fn: () => void | Promise<void>) => Promise<void>;

export interface UnitChecker {
  check: UnitCheck;
  passed: number;
  failed: number;
  failures: string[];
  /** Prints the final summary and sets process.exitCode on failure. */
  finish: () => void;
}

/**
 * Creates the runner state: `check` registers a named case and awaits it,
 * `finish` prints `=== All N unit test suites passed ===` (or the failure
 * list) and sets process.exitCode so CI fails on any failure.
 */
export function createChecker(banner: string): UnitChecker {
  const state: { passed: number; failed: number; failures: string[] } = {
    passed: 0,
    failed: 0,
    failures: []
  };

  console.log(banner);

  const check: UnitCheck = (name, fn) => {
    return Promise.resolve(fn())
      .then(() => {
        state.passed += 1;
        console.log('  ✓ ' + name);
      })
      .catch((err) => {
        state.failed += 1;
        const detail = err instanceof Error ? err.message : String(err);
        state.failures.push(`${name}: ${detail}`);
        console.error('  ✗ ' + name + ' -> ' + detail);
        // AUD-C1-055: persist the failure for the CI artifact (no-op without
        // CI_RESULTS_DIR) so red runs carry the failed-check context.
        recordFailure(banner, name, detail);
      });
  };

  const finish = (): void => {
    if (state.failed > 0) {
      console.error(`=== ${state.failed} unit test suites FAILED ===`);
      for (const f of state.failures) console.error('  FAIL: ' + f);
      process.exitCode = 1;
    } else if (state.passed === 0) {
      // SYS4-TST-005: a run that registered no checks (a botched runUnitTests
      // refactor or a removed run*Specs call) must fail, not print "All 0 unit
      // test suites passed" and exit 0.
      console.error('=== No unit test suites ran (0 passed, 0 failed) ===');
      console.error('  FAIL: the runner registered no checks — refusing to pass an empty run.');
      process.exitCode = 1;
    } else {
      console.log(`=== All ${state.passed} unit test suites passed ===`);
    }
  };

  return { check, passed: state.passed, failed: state.failed, failures: state.failures, finish };
}
