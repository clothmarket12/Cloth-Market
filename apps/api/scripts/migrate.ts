// Applies migrations in filename order against DATABASE_URL.
// Default mode skips 002 (psql \gexec dev setup; unnecessary when the
// role/database already exist) and 013+ (they require the postgres
// superuser — least-privilege grants, marketplace city SQL, admin status
// function, staff grants, returns, security hardening).
//
//   pnpm --filter @clothmarket/api migrate            # 001, 003..012
//   pnpm --filter @clothmarket/api migrate:super      # everything incl. 013..018 (fresh DB)
//   pnpm --filter @clothmarket/api migrate:super-only # only 013..018 (existing DB)
//
// Super mode connects with PG_SUPER_URL (falls back to DATABASE_URL, which
// in CI is already a superuser) — see .env.example and README.md.

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

import { Client } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';

const SUPER = process.argv.includes('--super') || process.argv.includes('--super-only');
const SUPER_ONLY = process.argv.includes('--super-only');
const SUPER_FILES = new Set([
  '013_least_privilege_grants.sql',
  '014_marketplace_city.sql',
  '015_admin_set_shop_status.sql',
  '016_staff_grants.sql',
  '017_return_requests.sql',
  '018_security_hardening.sql',
  '019_outbox.sql',
  '020_outbox_retry.sql',
  '021_outbox_stats.sql',
  '022_admin_ops.sql'
]);
const SKIP = SUPER_ONLY
  ? new Set<string>()
  : SUPER
    ? new Set(['002_dev_setup.sql'])
    : new Set([
        '002_dev_setup.sql',
        '013_least_privilege_grants.sql',
        '014_marketplace_city.sql',
        '015_admin_set_shop_status.sql',
        '016_staff_grants.sql',
        '017_return_requests.sql',
        '018_security_hardening.sql',
        '019_outbox.sql',
        '020_outbox_retry.sql',
        '021_outbox_stats.sql',
        '022_admin_ops.sql'
      ]);

async function main(): Promise<void> {
  const dir = join(__dirname, '..', 'migrations');
  const files = readdirSync(dir)
    .sort()
    .filter((f) => f.endsWith('.sql') && (SUPER_ONLY ? SUPER_FILES.has(f) : !SKIP.has(f)));
  const connectionString =
    process.env.PG_SUPER_URL ??
    process.env.DATABASE_URL ??
    'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (const file of files) {
      const sql = readFileSync(join(dir, file), 'utf8');
      await client.query(sql);
      console.log('applied ' + file);
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
