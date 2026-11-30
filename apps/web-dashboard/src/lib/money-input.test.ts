// AUD-C3-025 guard: money/percent form inputs must convert with the
// decimal-string helper (lib/decimal.ts), never a float multiply. A
// `Math.round(x * 100)` inside a source file would re-introduce the drift
// (1.005 * 100 === 100.49999999999999 rounds down to 100).
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

// Resolve against the package dir (pnpm --filter) or the repo root.
const candidates = [resolve(process.cwd(), 'src'), resolve(process.cwd(), 'apps/web-dashboard/src')];
const srcDir = candidates.find((p) => {
  try {
    return readdirSync(p).length > 0;
  } catch {
    return false;
  }
});
if (!srcDir) throw new Error('web-dashboard src not found from ' + process.cwd());

const offenders = sourceFiles(srcDir).filter((file) =>
  /Math\.round\([^;\n]*\*\s*100\s*\)/.test(readFileSync(file, 'utf-8'))
);

describe('money input conversion (AUD-C3-025 guard)', () => {
  it('never converts money with Math.round(x * 100) in source files', () => {
    expect(offenders).toEqual([]);
  });
});
