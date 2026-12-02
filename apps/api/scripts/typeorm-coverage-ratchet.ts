// SYS-TST-003: the TypeORM persistence layer (typeorm-*.repository.ts — the
// SQL/query-building code that moves money in production) had ZERO measured
// coverage in the only instrumented run (the in-memory unit suite), so a wrong
// WHERE clause or missing tenant filter could ship with every gate green.
//
// The live repo-parity suite exercises these repos behaviorally; this ratchet
// instruments that run with c8 and puts a per-file floor under the SQL layer:
//
//   pnpm test:coverage:typeorm         c8 over repo-parity:typeorm + this ratchet
//   ts-node scripts/typeorm-coverage-ratchet.ts --update
//                                      regenerate floors from a fresh run
//
// Floors carry a small tolerance so data-dependent branch differences between
// runs do not flap, while a wholesale regression (e.g. a newly added untested
// query block dropping several points, or the c8 glob breaking to 0) fails.

import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface FileBucket {
  lines: { covered: number; total: number; pct: number };
  functions: { covered: number; total: number; pct: number };
}

interface TypeormBaseline {
  note: string;
  generated: string;
  tolerance: number;
  patterns: Record<string, { lines: number; functions: number }>;
}

const BASELINE_PATH = join(__dirname, 'typeorm-coverage-baseline.json');
const SUMMARY_PATH = join(__dirname, '..', 'coverage-typeorm', 'coverage-summary.json');
const TOLERANCE = 3; // percentage points
// These two must be exercised by the repo-parity contract, else the run is
// broken (wrong cwd/glob or the contract no longer imports the repo).
const REQUIRED = ['orders/typeorm-orders.repository.ts', 'catalog/typeorm-catalog.repository.ts'];
const SRC_MODULES_DIR = join(__dirname, '..', 'src', 'modules');

function relativeKey(normalized: string): string | undefined {
  const marker = 'modules/';
  const idx = normalized.indexOf(marker);
  if (idx === -1) return undefined;
  return normalized.slice(idx + marker.length);
}

/** Every typeorm-*.repository.ts file in a c8 summary -> { lines, functions } pct. */
export function summarizeTypeorm(summary: Record<string, unknown>): Record<string, { lines: number; functions: number }> {
  const out: Record<string, { lines: number; functions: number }> = {};
  for (const [path, value] of Object.entries(summary)) {
    if (path === 'total') continue;
    const normalized = path.replace(/\\/g, '/');
    if (!/typeorm-.*\.repository\.ts$/.test(normalized)) continue;
    const key = relativeKey(normalized);
    if (!key) continue;
    const file = value as FileBucket;
    if (!file || typeof file.lines?.pct !== 'number') continue;
    out[key] = { lines: file.lines.pct, functions: file.functions.pct };
  }
  return out;
}

/** Filesystem path of a summarized typeorm repo key (e.g. `orders/typeorm-orders.repository.ts`). */
export function typeormSourcePath(key: string): string {
  return join(SRC_MODULES_DIR, key);
}

/** True when a summarized typeorm repo's source file exists and is non-empty. */
export function sourceFileHasContent(key: string): boolean {
  try {
    return statSync(typeormSourcePath(key)).size > 0;
  } catch {
    return false;
  }
}

/**
 * SYS3-TST-001: keys of typeorm repos measured at a 0% lines floor whose source
 * file is non-empty. A fresh 0 for a repo that has real code almost always means
 * the repo-parity run stopped importing it — --update refuses to write the
 * toothless floor (mirrors the in-memory ratchet's zeroFloorRefusals).
 */
export function zeroFloorTypeormRefusals(
  fresh: Record<string, { lines: number; functions: number }>,
  hasSourceContent: (key: string) => boolean
): string[] {
  return Object.entries(fresh)
    .filter(([, v]) => v.lines === 0)
    .filter(([key]) => hasSourceContent(key))
    .map(([key]) => key);
}

/** Pure comparison with tolerance; returns failure strings (empty = pass). */
export function ratchetTypeorm(
  fresh: Record<string, { lines: number; functions: number }>,
  baseline: TypeormBaseline
): string[] {
  const failures: string[] = [];
  for (const required of REQUIRED) {
    if (!fresh[required]) failures.push(`${required}: absent from the coverage summary (repo-parity did not exercise it)`);
  }
  // SYS3-TST-001: a typeorm repo present in the fresh summary but absent from
  // the baseline is a NEW (or renamed/re-added) SQL repository — it must not
  // ship green without a committed floor (mirrors the in-memory ratchet).
  for (const key of Object.keys(fresh)) {
    if (!baseline.patterns[key]) {
      failures.push(`${key}: new typeorm repository with no baseline floor (run \`ts-node scripts/typeorm-coverage-ratchet.ts --update\` to add it)`);
    }
  }
  for (const [key, floors] of Object.entries(baseline.patterns)) {
    const current = fresh[key];
    if (!current) {
      failures.push(`${key}: absent from the fresh summary (run --update if the file moved)`);
      continue;
    }
    if (current.lines < floors.lines - baseline.tolerance) {
      failures.push(`${key}: lines ${current.lines}% < floor ${floors.lines}% (tolerance ${baseline.tolerance})`);
    }
    if (current.functions < floors.functions - baseline.tolerance) {
      failures.push(`${key}: functions ${current.functions}% < floor ${floors.functions}% (tolerance ${baseline.tolerance})`);
    }
  }
  return failures;
}

function main(): void {
  const summary = JSON.parse(readFileSync(SUMMARY_PATH, 'utf8')) as Record<string, unknown>;
  const fresh = summarizeTypeorm(summary);
  const update = process.argv.includes('--update');

  if (update) {
    if (Object.keys(fresh).length < 2) {
      console.error(`Refusing to write the baseline: only ${Object.keys(fresh).length} typeorm repository file(s) in the summary.`);
      process.exitCode = 1;
      return;
    }
    for (const required of REQUIRED) {
      if (!fresh[required]) {
        console.error(`Refusing to write the baseline: ${required} absent (the repo-parity run did not exercise it).`);
        process.exitCode = 1;
        return;
      }
    }
    // SYS3-TST-001: never write a 0% lines floor for a repo whose source file
    // has real code — that is a repo-parity run that stopped importing it, not
    // a genuinely untested repo. --force is the conscious bypass (same escape
    // the in-memory ratchet offers).
    const zeroFloors = zeroFloorTypeormRefusals(fresh, sourceFileHasContent);
    if (!process.argv.includes('--force') && zeroFloors.length > 0) {
      console.error(
        'Refusing to write a 0% lines floor for typeorm repo(s) with non-empty source: ' +
          zeroFloors.join(', ') +
          '. The repo-parity:typeorm suite did not exercise them. Add contract cases and re-try, or pass --force for a conscious 0 floor.'
      );
      process.exitCode = 1;
      return;
    }
    const baseline: TypeormBaseline = {
      note:
        'SYS-TST-003: per-file floors for the TypeORM persistence layer, measured by instrumenting ' +
        'repo-parity:typeorm with c8. Regenerate via `ts-node scripts/typeorm-coverage-ratchet.ts --update`.',
      generated: new Date().toISOString(),
      tolerance: TOLERANCE,
      patterns: fresh
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
    console.log('typeorm-coverage-baseline.json regenerated:');
    for (const [k, v] of Object.entries(fresh)) console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
    return;
  }

  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as TypeormBaseline;
  const failures = ratchetTypeorm(fresh, baseline);
  for (const [k, v] of Object.entries(fresh)) console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
  if (failures.length > 0) {
    for (const f of failures) console.error('  TYPEORM RATCHET FAIL: ' + f);
    process.exitCode = 1;
  } else {
    console.log(`TypeORM coverage ratchet passed (tolerance ${baseline.tolerance}pt).`);
  }
}

if (require.main === module) {
  main();
}
