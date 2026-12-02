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
  /**
   * SYS4-TST-006: floors for the DB-backed service-layer files the
   * repo-parity:typeorm suite exercises (orchestration-level 23505 / RLS /
   * transactional-race branches the in-memory unit run cannot reach). Optional
   * — recorded by `--update` on a DB host and enforced like `patterns` once
   * present, so a silently-removed DB test is caught without breaking CI
   * before a DB-capable maintainer records the first baseline.
   */
  servicePatterns?: Record<string, { lines: number; functions: number }>;
}

const BASELINE_PATH = join(__dirname, 'typeorm-coverage-baseline.json');
const SUMMARY_PATH = join(__dirname, '..', 'coverage-typeorm', 'coverage-summary.json');
// SYS4-TST-004: 1pt, aligned with the in-memory ratchet's platform-variance
// tolerance. A 3pt tolerance on low-coverage SQL repos let a ~3pt real drop
// (a newly added untested WHERE/tenant filter) ship green; 1pt still absorbs
// cross-platform noise while catching a genuine SQL regression.
const TOLERANCE = 1; // percentage points
// These two must be exercised by the repo-parity contract, else the run is
// broken (wrong cwd/glob or the contract no longer imports the repo).
const REQUIRED = ['orders/typeorm-orders.repository.ts', 'catalog/typeorm-catalog.repository.ts'];
const SRC_MODULES_DIR = join(__dirname, '..', 'src', 'modules');
const SRC_DIR = join(__dirname, '..', 'src');

// SYS4-TST-006: the service files the repo-parity:typeorm suite instantiates
// directly (PosService, NotificationService, subscription-gate) — the service
// orchestration that maps DB outcomes (23505, RLS failures, races) into
// domain behaviour. key -> the c8 summary path suffix and the src/-relative
// source path (for the zero-floor refusal check).
const SERVICE_FILES: Record<string, { summary: string; src: string }> = {
  'pos/pos.service.ts': {
    summary: 'src/modules/pos/pos.service.ts',
    src: 'modules/pos/pos.service.ts'
  },
  'notifications/notifications.service.ts': {
    summary: 'src/modules/notifications/notifications.service.ts',
    src: 'modules/notifications/notifications.service.ts'
  },
  'common/billing/subscription-gate.ts': {
    summary: 'src/common/billing/subscription-gate.ts',
    src: 'common/billing/subscription-gate.ts'
  }
};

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

/** SYS4-TST-006: coverage of the DB-backed service files (see SERVICE_FILES). */
export function summarizeServices(
  summary: Record<string, unknown>
): Record<string, { lines: number; functions: number }> {
  const out: Record<string, { lines: number; functions: number }> = {};
  for (const [path, value] of Object.entries(summary)) {
    if (path === 'total') continue;
    const normalized = path.replace(/\\/g, '/');
    for (const [key, def] of Object.entries(SERVICE_FILES)) {
      if (normalized.endsWith(def.summary)) {
        const file = value as FileBucket;
        if (file && typeof file.lines?.pct === 'number') {
          out[key] = { lines: file.lines.pct, functions: file.functions.pct };
        }
        break;
      }
    }
  }
  return out;
}

/** Source path of a tracked service key (for the zero-floor refusal check). */
export function serviceSourcePath(key: string): string {
  return join(SRC_DIR, SERVICE_FILES[key].src);
}

/** SYS4-TST-006: service files measured at a 0% lines floor with real source —
 *  the repo-parity run stopped exercising them, so refuse the toothless floor. */
export function zeroFloorServiceRefusals(
  fresh: Record<string, { lines: number; functions: number }>
): string[] {
  return Object.entries(fresh)
    .filter(([, v]) => v.lines === 0)
    .filter(([key]) => {
      try {
        return statSync(serviceSourcePath(key)).size > 0;
      } catch {
        return false;
      }
    })
    .map(([key]) => key);
}

/** SYS4-TST-006: enforce committed service floors (and catch new un-baselined
 *  service files) once a service baseline exists; informational otherwise. */
export function ratchetServiceFloors(
  fresh: Record<string, { lines: number; functions: number }>,
  baseline: TypeormBaseline
): string[] {
  const failures: string[] = [];
  const floors = baseline.servicePatterns ?? {};
  const baselined = Object.keys(floors).length > 0;
  for (const key of Object.keys(SERVICE_FILES)) {
    const floor = floors[key];
    if (floor === undefined) {
      // A service file the repo-parity suite exercises but that has no floor:
      // fail only once a service baseline exists (i.e. a maintainer has opted
      // into the gate), so the pre-baseline CI run is not broken.
      if (baselined && fresh[key]) {
        failures.push(`${key}: new DB-backed service file with no baseline floor (run --update on a DB host to add it)`);
      }
      continue;
    }
    const current = fresh[key];
    if (!current) {
      failures.push(`${key}: absent from the fresh summary (repo-parity did not exercise it)`);
      continue;
    }
    if (current.lines < floor.lines - baseline.tolerance) {
      failures.push(`${key}: lines ${current.lines}% < floor ${floor.lines}% (tolerance ${baseline.tolerance})`);
    }
    if (current.functions < floor.functions - baseline.tolerance) {
      failures.push(`${key}: functions ${current.functions}% < floor ${floor.functions}% (tolerance ${baseline.tolerance})`);
    }
  }
  return failures;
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
    const freshServices = summarizeServices(summary);
    // SYS4-TST-006: never write a 0% lines floor for a service file with real
    // source (the repo-parity run stopped exercising it), same escape hatch as
    // the repository floors.
    const zeroServiceFloors = zeroFloorServiceRefusals(freshServices);
    if (!process.argv.includes('--force') && zeroServiceFloors.length > 0) {
      console.error(
        'Refusing to write a 0% lines floor for DB-backed service file(s) with non-empty source: ' +
          zeroServiceFloors.join(', ') +
          '. The repo-parity:typeorm suite did not exercise them. Add contract cases and re-try, or pass --force for a conscious 0 floor.'
      );
      process.exitCode = 1;
      return;
    }
    const baseline: TypeormBaseline = {
      note:
        'SYS-TST-003: per-file floors for the TypeORM persistence layer, measured by instrumenting ' +
        'repo-parity:typeorm with c8. Regenerate via `ts-node scripts/typeorm-coverage-ratchet.ts --update`. ' +
        'SYS4-TST-006: servicePatterns floors the DB-backed service branches the suite exercises.',
      generated: new Date().toISOString(),
      tolerance: TOLERANCE,
      patterns: fresh,
      servicePatterns: freshServices
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
    console.log('typeorm-coverage-baseline.json regenerated:');
    for (const [k, v] of Object.entries(fresh)) console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
    if (Object.keys(freshServices).length > 0) {
      console.log('DB-backed service floors:');
      for (const [k, v] of Object.entries(freshServices)) console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
    }
    return;
  }

  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as TypeormBaseline;
  const freshServices = summarizeServices(summary);
  const failures = ratchetTypeorm(fresh, baseline);
  const serviceFailures = ratchetServiceFloors(freshServices, baseline);
  for (const [k, v] of Object.entries(fresh)) console.log(`  ${k}: lines ${v.lines}% / functions ${v.functions}%`);
  if (!baseline.servicePatterns || Object.keys(baseline.servicePatterns).length === 0) {
    console.log(
      'SYS4-TST-006: DB-backed service floors not yet baselined — run `ts-node scripts/typeorm-coverage-ratchet.ts --update` on a DB host to record them.'
    );
  } else {
    for (const [k, v] of Object.entries(freshServices)) console.log(`  service ${k}: lines ${v.lines}% / functions ${v.functions}%`);
  }
  if (failures.length > 0 || serviceFailures.length > 0) {
    for (const f of failures) console.error('  TYPEORM RATCHET FAIL: ' + f);
    for (const f of serviceFailures) console.error('  SERVICE FLOOR FAIL: ' + f);
    process.exitCode = 1;
  } else {
    console.log(`TypeORM coverage ratchet passed (tolerance ${baseline.tolerance}pt).`);
  }
}

if (require.main === module) {
  main();
}
