import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from 'dotenv';

// Loads the repo-root .env before any module evaluates env-dependent config.
// The nest process may run with any cwd, so walk up to the repo root.
let dir = process.cwd();
for (let i = 0; i < 5; i++) {
  const candidate = join(dir, '.env');
  if (existsSync(candidate)) {
    config({ path: candidate });
    console.log('[env] loaded ' + candidate);
    break;
  }
  dir = resolve(dir, '..');
}
console.log('[env] cwd=' + process.cwd() + ' DATABASE_URL=' + (process.env.DATABASE_URL ? 'set' : 'MISSING'));
