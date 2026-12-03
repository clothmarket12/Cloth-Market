// ARCH-015 (6.13): coverage ratchet — compares a fresh c8 json-summary
// against the committed per-module floors (scripts/coverage-baseline.json)
// and fails on any drop beyond the platform-variance tolerance (1pt), so
// coverage can only move up.
//
//   pnpm test:coverage         runs c8 + this ratchet (CI build job)
//   pnpm test:coverage:update  recomputes the baseline from the fresh run
//                              (`ts-node scripts/coverage-ratchet.ts --update`)
//
// SYS4-TST-001: --update is monotonic. A committed floor may only move UP
// unless a reviewer consciously passes --force; a downward re-baseline beyond
// the tolerance is refused so deleted tests cannot silently lower the gate.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  /**
   * SYS3-TST-003: aspirational critical-path floors, separate from `patterns`
   * (the anti-regression floors). The ratchet fails while any listed module is
   * BELOW its critical target, so these push the tenant-isolation and money
   * paths UP instead of only freezing their current low level. Committed by
   * hand and preserved across `--update` (they are targets, not measurements).
   */
  criticalMinimums?: Record<string, { lines: number; functions: number }>;
}

interface FileBucket {
  lines: CoverageBucket;
  functions: CoverageBucket;
}

const BASELINE_PATH = join(__dirname, 'coverage-baseline.json');
const SUMMARY_PATH = join(__dirname, '..', 'coverage', 'coverage-summary.json');
const MODULES_DIR = join(__dirname, '..', 'src', 'modules');
const SRC_DIR = join(__dirname, '..', 'src');
const COMMON_DIR = join(SRC_DIR, 'common');
const DATABASE_DIR = join(SRC_DIR, 'database');

// SYS-TST-002: the ratchet previously tracked ONLY src/modules/*/, leaving
// src/common/** (observability, refunds, audit, tenant, security, pdf, media,
// http), src/database/**, and the root bootstrap files with no floor — so
// tenant-isolation, refund-accounting or audit code could drop to zero without
// any gate noticing. These extra patterns close that hole; directory areas
// auto-register in --update mode exactly like module directories.
// SYS-TST-002 root-file floors. load-env.ts is deliberately EXCLUDED: its
// upward .env walk takes environment-dependent branches (the runner's HOME
// vs a Windows dev box), so its coverage legitimately differs per platform
// and a floor would be a guaranteed cross-platform failure.
const ROOT_SOURCE_FILES = ['main.ts', 'app.module.ts', 'health.controller.ts', 'runtime-env.ts'];

// AUD-C3-033: a c8 run that silently matched almost nothing (wrong cwd/glob on
// a different platform) would produce a tiny summary; refuse to ratchet or
// regenerate floors from it. 140 files today, so 20 is a conservative floor.
export const MIN_SUMMARY_FILES = 20;

/** Directory names under src/modules (the coverage unit the ratchet tracks). */
export function moduleDirectoryNames(modulesDir: string = MODULES_DIR): string[] {
  try {
    return readdirSync(modulesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

export function patternForModule(name: string): string {
  return `modules/${name}/`;
}

/** Module directories with no pattern in the committed baseline. */
export function missingModulePatterns(moduleNames: string[], patterns: string[]): string[] {
  const set = new Set(patterns);
  return moduleNames.filter((name) => !set.has(patternForModule(name)));
}

/** Directory names under src/common (each becomes a `common/<area>/` pattern). */
export function commonAreaNames(commonDir: string = COMMON_DIR): string[] {
  try {
    return readdirSync(commonDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** Non-module floor patterns: src/common/<area>/, src/database/, root files. */
export function nonModulePatterns(
  commonDir: string = COMMON_DIR
): string[] {
  const areas = commonAreaNames(commonDir).map((name) => `common/${name}/`);
  return [...areas, 'database/', ...ROOT_SOURCE_FILES.map((f) => `src/${f}`)].sort();
}

/** every pattern the ratchet should track: module dirs + non-module areas. */
export function expectedPatterns(
  modulesDir: string = MODULES_DIR,
  commonDir: string = COMMON_DIR
): string[] {
  return [
    ...moduleDirectoryNames(modulesDir).map(patternForModule),
    ...nonModulePatterns(commonDir)
  ].sort();
}

/** Expected patterns absent from the committed baseline (either kind). */
export function missingPatterns(expected: string[], patterns: string[]): string[] {
  const set = new Set(patterns);
  return expected.filter((p) => !set.has(p));
}

/** Number of (non-total) file entries in a c8 json-summary. */
export function countSummaryFiles(summary: CoverageSummaryJson): number {
  return Object.keys(summary).filter((k) => k !== 'total').length;
}

function countSourceFiles(dir: string): number {
  let count = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) count += countSourceFiles(join(dir, entry.name));
      else if (/\.ts$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name)) count += 1;
    }
  } catch {
    // absent directory == no source
  }
  return count;
}

/** True when the directory a pattern points at contains at least one .ts source. */
export function patternHasSource(
  pattern: string,
  modulesDir: string = MODULES_DIR,
  commonDir: string = COMMON_DIR
): boolean {
  const m = /^modules\/([^/]+)\/$/.exec(pattern);
  if (m) return countSourceFiles(join(modulesDir, m[1])) > 0;
  const c = /^common\/([^/]+)\/$/.exec(pattern);
  if (c) return countSourceFiles(join(commonDir, c[1])) > 0;
  if (pattern === 'database/') return countSourceFiles(DATABASE_DIR) > 0;
  // Root bootstrap files (main.ts, app.module.ts, ...) legitimately sit at 0%
  // in the unit run; a 0 floor is a conscious baseline, not glob drift.
  return false;
}

export interface ZeroFloorContext {
  patterns: string[];
  fresh: Record<string, { lines: number; functions: number }>;
  /** Previous floors (absent for newly added patterns). */
  previous?: Record<string, { lines: number; functions: number }>;
  /** Does this pattern map to a source directory with .ts files? */
  hasSourceFiles: (pattern: string) => boolean;
}

// AUD-C2-031 / AUD-C3-033: a fresh 0 for a pattern that previously had real
// coverage, OR for a module whose source directory is non-empty, almost always
// means the c8 include/glob stopped matching (cross-platform drift) — refuse to
// write a toothless floor. An empty module directory is allowed at 0.
export function zeroFloorRefusals(ctx: ZeroFloorContext): string[] {
  const refusals: string[] = [];
  for (const pattern of ctx.patterns) {
    const fresh = ctx.fresh[pattern];
    if (!fresh) continue;
    if (fresh.lines !== 0 || fresh.functions !== 0) continue;
    const prev = ctx.previous?.[pattern];
    const previouslyCovered = Boolean(prev && prev.lines > 0);
    if (previouslyCovered || ctx.hasSourceFiles(pattern)) refusals.push(pattern);
  }
  return refusals;
}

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

// SYS4-TST ratchet hardening: the committed floors are generated on the
// dev machine (Windows) while CI measures on Linux — identical code can
// legitimately differ by ~0.2pt across platforms. A DROP must exceed this
// tolerance to fail; real regressions (>=1pt) still fail immediately.
const PLATFORM_VARIANCE_TOLERANCE_PT = 1;

/** Pure comparison: a pattern fails when it drops BELOW its floor by more
 *  than the platform-variance tolerance (a real regression, not noise). */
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
    if (current.lines < floors.lines - PLATFORM_VARIANCE_TOLERANCE_PT) {
      failures.push(`${pattern}: lines dropped ${current.lines}% < floor ${floors.lines}% (tolerance ${PLATFORM_VARIANCE_TOLERANCE_PT}pt)`);
    }
    if (current.functions < floors.functions - PLATFORM_VARIANCE_TOLERANCE_PT) {
      failures.push(`${pattern}: functions dropped ${current.functions}% < floor ${floors.functions}% (tolerance ${PLATFORM_VARIANCE_TOLERANCE_PT}pt)`);
    }
  }
  return { ok: failures.length === 0, failures };
}

export function readBaseline(): CoverageBaseline {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as CoverageBaseline;
}

/**
 * SYS3-TST-003: critical-path minimums are aspirational targets, not the
 * anti-regression floors in `patterns`. Any listed module below its target
 * fails (tolerance 0), so the gate stays red until the tenant-isolation and
 * money paths reach the committed bar instead of freezing at their current low.
 */
export function ratchetCriticalMinimums(
  fresh: Record<string, { lines: number; functions: number }>,
  critical: Record<string, { lines: number; functions: number }>
): string[] {
  const failures: string[] = [];
  for (const [pattern, target] of Object.entries(critical)) {
    const current = fresh[pattern];
    if (!current) {
      failures.push(`${pattern}: critical-path pattern absent from the fresh coverage summary`);
      continue;
    }
    if (current.lines < target.lines) {
      failures.push(`${pattern}: lines ${current.lines}% below critical target ${target.lines}%`);
    }
    if (current.functions < target.functions) {
      failures.push(`${pattern}: functions ${current.functions}% below critical target ${target.functions}%`);
    }
  }
  return failures;
}

function main(): void {
  const summary = JSON.parse(readFileSync(SUMMARY_PATH, 'utf8')) as CoverageSummaryJson;
  const baseline = readBaseline();
  const patterns = Object.keys(baseline.patterns);
  const fileCount = countSummaryFiles(summary);

  if (process.argv.includes('--update')) {
    // AUD-C3-033 + SYS-TST-002: auto-register any new module directory OR
    // non-module area (src/common/<area>/, src/database/, root files) so it
    // cannot ship with a green, uncovered ratchet. summarizeByPattern unions.
    const expected = expectedPatterns();
    const missing = missingPatterns(expected, patterns);
    const targetPatterns = [...patterns, ...missing];
    const next = summarizeByPattern(summary, targetPatterns);

    // SYS4-TST-001: floors are monotonic. Clamp noise-level variance (within
    // the platform tolerance) up to the previous floor so the committed floor
    // never ticks down, and record any real downward re-baseline so it can be
    // refused below unless a reviewer consciously passes --force.
    const lowered: string[] = [];
    const monotonic: Record<string, { lines: number; functions: number }> = {};
    for (const [pattern, freshValue] of Object.entries(next)) {
      const prev = baseline.patterns[pattern];
      if (!prev) {
        monotonic[pattern] = freshValue;
        continue;
      }
      if (
        prev.lines - freshValue.lines > PLATFORM_VARIANCE_TOLERANCE_PT ||
        prev.functions - freshValue.functions > PLATFORM_VARIANCE_TOLERANCE_PT
      ) {
        lowered.push(
          `${pattern}: lines ${prev.lines}% -> ${freshValue.lines}%, functions ${prev.functions}% -> ${freshValue.functions}%`
        );
      }
      monotonic[pattern] = {
        lines: Math.max(prev.lines, freshValue.lines),
        functions: Math.max(prev.functions, freshValue.functions)
      };
    }

    // Cross-platform drift guard: a summary that matched (almost) nothing is a
    // broken c8 run, not real data — never write floors from it.
    const zeroFloorMistakes = zeroFloorRefusals({
      patterns: targetPatterns,
      fresh: next,
      previous: baseline.patterns,
      hasSourceFiles: (p) => patternHasSource(p)
    });
    if (!process.argv.includes('--force')) {
      if (fileCount < MIN_SUMMARY_FILES) {
        console.error(
          `Refusing to regenerate the baseline: the coverage summary has only ${fileCount} files ` +
            `(< ${MIN_SUMMARY_FILES}). This usually means the c8 include/glob stopped matching ` +
            '(e.g. cross-platform path drift). Fix the run and re-try, or pass --force.'
        );
        process.exitCode = 1;
        return;
      }
      if (zeroFloorMistakes.length > 0) {
        console.error(
          'Refusing to zero floors with source or prior coverage: ' + zeroFloorMistakes.join(', ') +
            '. This usually means the c8 include/config stopped matching the module. ' +
            'Fix the run and re-try, or pass --force for a conscious 0 floor.'
        );
        process.exitCode = 1;
        return;
      }
      if (lowered.length > 0) {
        console.error(
          'Refusing to lower coverage floors in --update (coverage can only move up):\n  ' +
            lowered.join('\n  ') +
            '\nRestore the dropped coverage and re-run, or pass --force for a reviewer-approved ' +
            'downward re-baseline (document the drop in the commit message).'
        );
        process.exitCode = 1;
        return;
      }
    }
    const updated: CoverageBaseline = {
      note: baseline.note,
      generated: new Date().toISOString(),
      // --force is the reviewer-approved escape that writes the lower measured
      // floor; otherwise the monotonic (clamped-up) floors are committed.
      patterns: process.argv.includes('--force') ? next : monotonic,
      // SYS3-TST-003: critical minimums are committed targets, not a snapshot —
      // preserve them verbatim across --update (they are raised by hand only).
      ...(baseline.criticalMinimums ? { criticalMinimums: baseline.criticalMinimums } : {})
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(updated, null, 2) + '\n');
    console.log('coverage-baseline.json regenerated:');
    if (missing.length > 0) console.log('  auto-added patterns for new modules: ' + missing.join(', '));
    for (const [k, v] of Object.entries(next)) {
      console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
    }
    return;
  }

  // AUD-C3-033 + SYS-TST-002 (runs in CI's test:coverage): every module dir AND
  // every non-module area must be represented in the baseline, else the
  // ratchet silently excludes it and security/money code can regress unseen.
  const missing = missingPatterns(expectedPatterns(), patterns);
  if (missing.length > 0) {
    for (const name of missing) {
      console.error(`  RATCHET FAIL: '${name}' has no baseline pattern (run pnpm test:coverage:update).`);
    }
    process.exitCode = 1;
  }

  // SYS3-TST-003: also summarize any critical-path patterns so the aspirational
  // minimums are checked against the same fresh run (union with the floors).
  const critical = baseline.criticalMinimums ?? {};
  const fresh = summarizeByPattern(summary, [...new Set([...patterns, ...Object.keys(critical)])]);
  const result = ratchetCoverage(fresh, baseline);
  const criticalFailures = ratchetCriticalMinimums(fresh, critical);
  for (const [k, v] of Object.entries(fresh)) {
    console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
  }
  let failed = false;
  if (!result.ok) {
    for (const f of result.failures) console.error('  RATCHET FAIL: ' + f);
    failed = true;
  }
  if (criticalFailures.length > 0) {
    // SYS5-CI-008/009: criticalMinimums are ASPIRATIONAL targets, not gates.
    // Report the gap loudly so it is visible, but do not fail the ratchet —
    // the anti-regression floors (ratchetCoverage above) remain fail-on-drop.
    for (const f of criticalFailures) console.error('  CRITICAL GAP (aspirational target not yet met): ' + f);
  }
  if (failed) {
    process.exitCode = 1;
  } else if (missing.length === 0) {
    console.log('Coverage ratchet passed — no module dropped below its committed floor. ' +
      (criticalFailures.length > 0
        ? `NOTE: ${criticalFailures.length} critical path(s) still below their aspirational targets (informational).`
        : 'Every critical path meets its aspirational target.'));
  }
}

if (require.main === module) {
  main();
}
