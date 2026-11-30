// AUD-C1-055: shared failure-dump sink for the API ts-node suites. When
// CI_RESULTS_DIR is set (the CI e2e job), every failed check appends a JSONL
// line so the uploaded artifact carries name + detail + timestamp even for
// suites that print nothing else on failure.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function recordFailure(suite: string, name: string, detail: string): void {
  const dir = process.env.CI_RESULTS_DIR;
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, 'failures.jsonl'),
      JSON.stringify({
        suite,
        name,
        detail: detail.slice(0, 1000),
        at: new Date().toISOString()
      }) + '\n',
      'utf8'
    );
  } catch {
    // Dumping must never break the suite itself.
  }
}
