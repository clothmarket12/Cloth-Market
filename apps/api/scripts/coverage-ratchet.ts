// ARCH-015 (6.13): coverage ratchet — compares a fresh c8 json-summary
// against the committed per-module floors (scripts/coverage-baseline.json)
// and fails on ANY drop (tolerance 0), so coverage can only move up.
//
//   pnpm test:coverage         runs c8 + this ratchet (CI build job)
//   pnpm test:coverage:update  recomputes the baseline from the fresh run
//                              (`ts-node scripts/coverage-ratchet.ts --update`)

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CoverageBucket {
  covered: number;
  total: number;
  pct: number;
}

export interface CoverageSummaryJson {
  total?: CoverageBucket & Record<string, unknown>;
  [filePath: string]: unknown;
}

export interface CoverageBaseline {
  note: string;
  generated: string;
  patterns: Record<string, { lines: number; functions: number }>;
}

interface FileBucket {
  lines: CoverageBucket;
  functions: CoverageBucket;
}

const BASELINE_PATH = join(__dirname, 'coverage-baseline.json');
const SUMMARY_PATH = join(__dirname, '..', 'coverage', 'coverage-summary.json');

/** Groups a c8 json-summary by path substring and returns per-pattern pct. */
export function summarizeByPattern(
  summary: CoverageSummaryJson,
  patterns: string[]
): Record<string, { lines: number; functions: number }> {
  const out: Record<string, { lines: { covered: number; total: number }; functions: { covered: number; total: number } }> = {};
  for (const key of patterns) out[key] = { lines: { covered: 0, total: 0 }, functions: { covered: 0, total: 0 } };
  for (const [path, value] of Object.entries(summary)) {
    if (path === 'total') continue;
    const file = value as FileBucket | undefined;
    if (!file || typeof file.lines?.total !== 'number' || typeof file.functions?.total !== 'number') continue;
    const normalized = path.replace(/\\/g, '/');
    for (const key of patterns) {
      if (!normalized.includes(key)) continue;
      const bucket = out[key];
      bucket.lines.covered += file.lines.covered;
      bucket.lines.total += file.lines.total;
      bucket.functions.covered += file.functions.covered;
      bucket.functions.total += file.functions.total;
    }
  }
  const pct = (covered: number, total: number): number =>
    total > 0 ? Math.round((covered / total) * 1000) / 10 : 0;
  const result: Record<string, { lines: number; functions: number }> = {};
  for (const key of patterns) {
    result[key] = {
      lines: pct(out[key].lines.covered, out[key].lines.total),
      functions: pct(out[key].functions.covered, out[key].functions.total)
    };
  }
  return result;
}

/** Pure comparison: any pattern below its floor fails (tolerance 0). */
export function ratchetCoverage(
  fresh: Record<string, { lines: number; functions: number }>,
  baseline: CoverageBaseline
): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  for (const [pattern, floors] of Object.entries(baseline.patterns)) {
    const current = fresh[pattern];
    if (!current) {
      failures.push(`${pattern}: pattern absent from the fresh coverage summary`);
      continue;
    }
    if (current.lines < floors.lines) {
      failures.push(`${pattern}: lines dropped ${current.lines}% < floor ${floors.lines}%`);
    }
    if (current.functions < floors.functions) {
      failures.push(`${pattern}: functions dropped ${current.functions}% < floor ${floors.functions}%`);
    }
  }
  return { ok: failures.length === 0, failures };
}

export function readBaseline(): CoverageBaseline {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as CoverageBaseline;
}

function main(): void {
  const summary = JSON.parse(readFileSync(SUMMARY_PATH, 'utf8')) as CoverageSummaryJson;
  const baseline = readBaseline();
  const patterns = Object.keys(baseline.patterns);

  if (process.argv.includes('--update')) {
    const next = summarizeByPattern(summary, patterns);
    // AUD-C2-031: a 0 floor while the fresh run has real coverage is almost
    // always a config/glob mistake (the pattern stopped matching) — refuse to
    // silently write a toothless floor. Pass --force to record a 0 floor as a
    // conscious choice (e.g. a module genuinely without coverage).
    const zeroFloorMistakes = patterns.filter(
      (k) => (next[k]?.lines ?? 0) === 0 && (next[k]?.functions ?? 0) === 0 && (baseline.patterns[k]?.lines ?? 0) > 0
    );
    if (zeroFloorMistakes.length > 0 && !process.argv.includes('--force')) {
      console.error(
        'Refusing to zero floors that previously had coverage: ' + zeroFloorMistakes.join(', ') +
          '. This usually means the c8 include/config stopped matching the module. ' +
          'Fix the run and re-try, or pass --force for a conscious 0 floor.'
      );
      process.exitCode = 1;
      return;
    }
    const updated: CoverageBaseline = {
      note: baseline.note,
      generated: new Date().toISOString(),
      patterns: next
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(updated, null, 2) + '\n');
    console.log('coverage-baseline.json regenerated:');
    for (const [k, v] of Object.entries(next)) {
      console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
    }
    return;
  }

  const fresh = summarizeByPattern(summary, patterns);
  const result = ratchetCoverage(fresh, baseline);
  for (const [k, v] of Object.entries(fresh)) {
    console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
  }
  if (!result.ok) {
    for (const f of result.failures) console.error('  RATCHET FAIL: ' + f);
    process.exitCode = 1;
  } else {
    console.log('Coverage ratchet passed — no module dropped below its floor.');
  }
}

if (require.main === module) {
  main();
}
