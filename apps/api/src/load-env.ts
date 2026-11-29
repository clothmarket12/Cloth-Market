import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from 'dotenv';
import { logJson } from './common/observability/json-log';

// Loads the repo-root .env before any module evaluates env-dependent config.
// The nest process may run with any cwd, so walk up to the repo root.
let dir = process.cwd();
for (let i = 0; i < 5; i++) {
  const candidate = join(dir, '.env');
  if (existsSync(candidate)) {
    config({ path: candidate });
    logJson('info', '[env] loaded', { envFile: candidate });
    break;
  }
  dir = resolve(dir, '..');
}
logJson('info', '[env] bootstrap', {
  cwd: process.cwd(),
  databaseUrl: process.env.DATABASE_URL ? 'set' : 'MISSING'
});
