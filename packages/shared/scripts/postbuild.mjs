import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const cjsDir = join(distDir, 'cjs');
const esmDir = join(distDir, 'esm');

mkdirSync(cjsDir, { recursive: true });
mkdirSync(esmDir, { recursive: true });

writeFileSync(join(cjsDir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n', 'utf8');
writeFileSync(join(esmDir, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n', 'utf8');

// Clean up any stale flat dist/* artifacts from prior single-CJS builds.
for (const legacy of ['index.js', 'index.d.ts', 'index.d.ts.map', 'contracts.js', 'contracts.d.ts', 'contracts.d.ts.map']) {
  rmSync(join(distDir, legacy), { force: true });
}
