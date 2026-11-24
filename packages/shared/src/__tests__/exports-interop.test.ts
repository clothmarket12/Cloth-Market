import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as srcMod from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..', '..');
const cjsEntry = join(rootDir, 'dist', 'cjs', 'index.js');
const esmEntry = join(rootDir, 'dist', 'esm', 'index.js');
const cjsPkg = join(rootDir, 'dist', 'cjs', 'package.json');
const esmPkg = join(rootDir, 'dist', 'esm', 'package.json');

describe('dual CJS + ESM dist exports interop', () => {
  it('emits both CJS and ESM entrypoints with package type markers', () => {
    expect(existsSync(cjsEntry)).toBe(true);
    expect(existsSync(esmEntry)).toBe(true);
    expect(existsSync(cjsPkg)).toBe(true);
    expect(existsSync(esmPkg)).toBe(true);
  });

  it('exports identical runtime keys across src, dist/cjs, and dist/esm', async () => {
    const require = createRequire(import.meta.url);
    const cjsMod = require(cjsEntry) as Record<string, unknown>;
    const esmMod = (await import(pathToFileURL(esmEntry).href)) as Record<string, unknown>;

    const srcKeys = Object.keys(srcMod).sort();
    const cjsKeys = Object.keys(cjsMod).sort();
    const esmKeys = Object.keys(esmMod).sort();

    expect(cjsKeys).toEqual(srcKeys);
    expect(esmKeys).toEqual(srcKeys);
    expect(typeof cjsMod.calculateOrderTotals).toBe('function');
    expect(typeof esmMod.calculateOrderTotals).toBe('function');
    expect(typeof cjsMod.formatPaisa).toBe('function');
    expect(typeof esmMod.formatPaisa).toBe('function');
    expect(typeof cjsMod.parseApiResponse).toBe('function');
    expect(typeof esmMod.parseApiResponse).toBe('function');
  });
});
