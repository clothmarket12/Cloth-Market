// Applies migrations in filename order against DATABASE_URL with a
// schema_migrations ledger (F-13, F-057).
//
//   pnpm --filter @clothmarket/api migrate                                # pending non-super migrations
//   pnpm --filter @clothmarket/api migrate:super                          # all pending migrations (013+ superuser)
//   pnpm --filter @clothmarket/api migrate:super-only                     # super migrations (013+)
//   pnpm --filter @clothmarket/api migrate:super -- --reconcile-checksums # update drifted checksums then apply
//
// DB-013: --super/--super-only REFUSE to run without PG_SUPER_URL (no
// DATABASE_URL fallback), and every non-dev .sql file must be recorded in
// schema_migrations by the end of a run or the run exits non-zero.

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

import { Client } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';

const SUPER = process.argv.includes('--super') || process.argv.includes('--super-only');
const SUPER_ONLY = process.argv.includes('--super-only');
const RECONCILE_CHECKSUMS = process.argv.includes('--reconcile-checksums');

export function isSuperMigration(file: string): boolean {
  const prefix = parseInt(file.slice(0, 3), 10);
  return Number.isFinite(prefix) && prefix >= 13;
}

export function missingFromLedger(
  allFiles: string[],
  appliedVersions: string[]
): { super: string[]; regular: string[] } {
  const applied = new Set(appliedVersions);
  const missing = allFiles.filter((f) => f !== '002_dev_setup.sql' && !applied.has(f));
  return {
    super: missing.filter(isSuperMigration),
    regular: missing.filter((f) => !isSuperMigration(f))
  };
}

export function resolveConnectionString(env: NodeJS.ProcessEnv, superMode: boolean): string {
  if (superMode && !env.PG_SUPER_URL) {
    throw new Error(
      'migrate:super requires PG_SUPER_URL; refusing to fall back to DATABASE_URL ' +
        '(013+ REVOKE/GRANT statements would run as the app role). ' +
        'Set PG_SUPER_URL in .env or the environment, then re-run.'
    );
  }
  const url = (superMode ? env.PG_SUPER_URL : undefined) ?? env.DATABASE_URL;
  if (!url) {
    // DEV-024: never silently target a hardcoded local database.
    throw new Error(
      'No ' + (superMode ? 'PG_SUPER_URL' : 'DATABASE_URL') +
        ' configured — refusing to run migrations against a default database. Set it explicitly.'
    );
  }
  const mode = env.NODE_ENV ?? 'production';
  if (!superMode && !process.argv.includes('--allow-local') && mode !== 'development' && mode !== 'test') {
    try {
      const u = new URL(url);
      if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1') {
        throw new Error(
          'Refusing to migrate a localhost database in ' + mode + ' mode. ' +
            'Pass --allow-local to override (never for production deployments).'
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Refusing')) throw err;
      // Unparseable URL — let the pg client surface the connection error.
    }
  }
  return url;
}

// DEV-024: print only a redacted target (host + database, never credentials).
export function redactedTarget(url: string): string {
  try {
    const u = new URL(url);
    return (u.hostname || 'localhost') + '/' + (u.pathname.replace(/^\//, '') || '?');
  } catch {
    return '(unparseable target)';
  }
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

async function ensureLedger(
  client: Client,
  dir: string,
  allFiles: string[],
): Promise<Map<string, string>> {
  const reg = await client.query<{ reg: string | null }>(
    `SELECT to_regclass('public.schema_migrations')::text AS reg`,
  );
  if (!reg.rows[0]?.reg) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    try {
      await client.query(`GRANT SELECT ON schema_migrations TO clothmarket`);
    } catch {
      /* app role may not need self-grant */
    }
  }

  const existing = await client.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations',
  );
  const applied = new Map<string, string>(existing.rows.map((r) => [r.version, r.checksum]));

  // If the DB was provisioned before schema_migrations existed, seed only
  // ranges whose sentinel objects are actually present (F-057).
  if (applied.size === 0) {
    const sentinels = await client.query<{
      has_001_012: boolean;
      has_013_016: boolean;
      has_017_018: boolean;
      has_019_021: boolean;
      has_022: boolean;
    }>(`
      SELECT
        (to_regclass('public.tenants') IS NOT NULL
         AND to_regclass('public.checkout_idempotency') IS NOT NULL) AS has_001_012,
        (to_regprocedure('public.admin_set_shop_status(uuid,shop_status)') IS NOT NULL
         OR to_regprocedure('public.admin_set_shop_status(uuid,shop_status,text)') IS NOT NULL) AS has_013_016,
        (to_regclass('public.return_requests') IS NOT NULL
         AND (to_regprocedure('public.public_create_return_request(text,text,uuid,integer,text)') IS NOT NULL
              OR to_regprocedure('public.public_create_return_request(text,text,uuid,integer,text,text)') IS NOT NULL)) AS has_017_018,
        (to_regprocedure('public.outbox_stats()') IS NOT NULL) AS has_019_021,
        (to_regprocedure('public.outbox_stuck(integer)') IS NOT NULL) AS has_022
    `);
    const s = sentinels.rows[0];
    if (s?.has_001_012) {
      const seedFiles = allFiles.filter((file) => {
        const n = parseInt(file.slice(0, 3), 10);
        if (!Number.isFinite(n) || file === '002_dev_setup.sql') return false;
        if (n >= 1 && n <= 12) return s.has_001_012;
        if (n >= 13 && n <= 16) return s.has_013_016;
        if (n >= 17 && n <= 18) return s.has_017_018;
        if (n >= 19 && n <= 21) return s.has_019_021;
        if (n === 22) return s.has_022;
        return false;
      });
      for (const file of seedFiles) {
        const checksum = sha256(readFileSync(join(dir, file), 'utf8'));
        await client.query(
          `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
          [file, checksum],
        );
        applied.set(file, checksum);
      }
    }
  }

  // Verify SHA-256 checksums for all already-applied migrations (F-057)
  const fileSet = new Set(allFiles);
  const mismatches: string[] = [];
  for (const [version, storedChecksum] of applied.entries()) {
    if (!fileSet.has(version)) continue;
    const diskChecksum = sha256(readFileSync(join(dir, version), 'utf8'));
    if (storedChecksum !== diskChecksum) {
      if (RECONCILE_CHECKSUMS) {
        await client.query(
          `UPDATE schema_migrations SET checksum = $1 WHERE version = $2`,
          [diskChecksum, version],
        );
        applied.set(version, diskChecksum);
        console.log('reconciled checksum for ' + version);
      } else {
        mismatches.push(`${version} (db=${storedChecksum.slice(0, 12)} disk=${diskChecksum.slice(0, 12)})`);
      }
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Migration checksum drift detected for: ${mismatches.join(', ')}. ` +
        `Never edit applied migrations; run with "migrate:super -- --reconcile-checksums" to reconcile intentional drift.`,
    );
  }

  return applied;
}

async function main(): Promise<void> {
  if (RECONCILE_CHECKSUMS && !SUPER) {
    throw new Error('--reconcile-checksums requires --super');
  }

  const dir = join(__dirname, '..', 'migrations');
  const allFiles = readdirSync(dir)
    .sort()
    .filter((f) => f.endsWith('.sql'));
  const files = allFiles.filter((f) => {
    if (f === '002_dev_setup.sql') return false;
    if (SUPER_ONLY) return isSuperMigration(f);
    if (SUPER) return true;
    return !isSuperMigration(f);
  });

  const connectionString = resolveConnectionString(process.env, SUPER);
  console.log('migrate target: ' + redactedTarget(connectionString));
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const applied = await ensureLedger(client, dir, allFiles);
    for (const file of files) {
      if (applied.has(file)) {
        console.log('skipped ' + file + ' (already in schema_migrations)');
        continue;
      }
      const sql = readFileSync(join(dir, file), 'utf8');
      const checksum = sha256(sql);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO schema_migrations (version, checksum, applied_at)
           VALUES ($1, $2, now())
           ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
          [file, checksum],
        );
        await client.query('COMMIT');
        console.log('applied ' + file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    // DB-013: a 'successful' run must not leave any non-dev migration
    // unapplied (e.g. plain `migrate` on a fresh DB skipping 013+).
    const ledger = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const missing = missingFromLedger(
      allFiles,
      ledger.rows.map((r) => r.version)
    );
    if (missing.super.length > 0 || missing.regular.length > 0) {
      if (missing.super.length > 0) {
        console.error(
          'FAILED: super migrations not in the ledger: ' +
            missing.super.join(', ') +
            ' (re-run with: pnpm --filter @clothmarket/api migrate:super)'
        );
      }
      if (missing.regular.length > 0) {
        console.error(
          'FAILED: regular migrations not in the ledger: ' +
            missing.regular.join(', ') +
            ' (re-run with: pnpm --filter @clothmarket/api migrate)'
        );
      }
      process.exitCode = 1;
      throw new Error('migration ledger incomplete — refusing to report a successful run');
    }

    // Audit (QA/release-readiness): demo seed data is structurally required by
    // later migrations (007/008/023 reference the demo tenant), so it cannot be
    // skipped. In production mode, neutralize the demo tenant's live exposure:
    // suspend it so marketplace listings, shop pages, and checkout reject it.
    if (process.env.NODE_ENV === 'production') {
      await client.query(
        `UPDATE tenants SET status = 'suspended'
         WHERE id = '11111111-1111-4111-8111-111111111111' AND slug = 'demo-shop' AND status <> 'suspended'`,
      );
      console.log('production: suspended demo-shop tenant (seed data kept inert)');

      // DB-001: fail the deploy if any platform admin exists that is not
      // explicitly provisioned via PLATFORM_ADMIN_PHONES (scripts/admin.ts).
      const provisionedPhones = (process.env.PLATFORM_ADMIN_PHONES ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const { rows } = await client.query<{ phone: string }>(
        `WITH provisioned AS (
           SELECT normalize_pk_phone(x) AS p FROM unnest($1::text[]) AS x
         )
         SELECT u.phone
           FROM users u
          WHERE u.is_platform_admin
            AND NOT EXISTS (SELECT 1 FROM provisioned WHERE provisioned.p = normalize_pk_phone(u.phone))`,
        [provisionedPhones]
      );
      if (rows.length > 0) {
        throw new Error(
          `Unprovisioned platform admin account(s) present: ${rows.map((r) => r.phone).join(', ')}. ` +
            `Provision them explicitly via 'pnpm --filter @clothmarket/api admin:provision' ` +
            `(PLATFORM_ADMIN_PHONES) or demote the account, then re-run migrate.`
        );
      }
    }
  } finally {
    await client.end();
  }
}

// DB-013: only run the CLI when executed directly, so test scripts can import
// the exported helpers without triggering a migration run.
if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
