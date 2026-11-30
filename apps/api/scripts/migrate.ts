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
//
// DB-012 (expand/contract migration discipline):
//   * every file runs under SET LOCAL lock_timeout = MIGRATE_LOCK_TIMEOUT
//     (default 3000ms) and is retried MIGRATE_LOCK_RETRIES times (default 5)
//     with exponential backoff on SQLSTATE 55P03 (lock_not_available), so a
//     deploy fails fast instead of queueing behind long writes.
//   * a file whose first 10 lines contain "-- migrate: non-transactional"
//     runs in autocommit (CONCURRENTLY cannot run inside a transaction);
//     every statement in such a file must be idempotent (IF NOT EXISTS)
//     because a failure keeps earlier statements applied.
//   * migrations numbered >= 041 must follow expand/contract: CHECK
//     constraints are added NOT VALID then enforced with VALIDATE
//     CONSTRAINT, and index builds use CREATE INDEX CONCURRENTLY. A file
//     may opt out with "-- migrate: expand-contract-exempt <reason>".
//   * a session advisory lock serializes concurrent migrate runs.
//   * there are no down migrations: destructive migrations require PITR
//     restore — see docs/Deployment-Runbook.md section 4.

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

import { Client } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';

const SUPER = process.argv.includes('--super') || process.argv.includes('--super-only');
const SUPER_ONLY = process.argv.includes('--super-only');
const RECONCILE_CHECKSUMS = process.argv.includes('--reconcile-checksums');

// DB-012 (expand/contract discipline) — markers and defaults.
const NON_TRANSACTIONAL_MARKER = 'migrate: non-transactional';
const EXPAND_CONTRACT_EXEMPT_MARKER = 'migrate: expand-contract-exempt';
const EXPAND_CONTRACT_FROM = 41; // first migration prefix under the discipline
const DEFAULT_LOCK_TIMEOUT_MS = 3000;
const DEFAULT_LOCK_RETRIES = 5;
const LOCK_NOT_AVAILABLE = '55P03';

// A file runs outside a transaction only when its header (first 10 lines)
// opts in — CONCURRENTLY cannot run inside a transaction.
export function isNonTransactional(sql: string): boolean {
  return sql.split(/\r?\n/).slice(0, 10).some((line) => line.includes(NON_TRANSACTIONAL_MARKER));
}

// Explicit opt-out from the expand/contract checks (must carry a reason).
export function isExpandContractExempt(sql: string): boolean {
  return sql.split(/\r?\n/).slice(0, 10).some((line) => line.includes(EXPAND_CONTRACT_EXEMPT_MARKER));
}

// Checks for files that opt into non-transactional execution.
export function nonTransactionalViolations(sql: string): string[] {
  const violations: string[] = [];
  if (!/\bCONCURRENTLY\b/i.test(sql)) {
    violations.push('non-transactional files must contain CREATE INDEX CONCURRENTLY (nothing else needs to leave the transaction)');
  }
  if (!/\bIF\s+NOT\s+EXISTS\b/i.test(sql)) {
    violations.push('non-transactional files must be idempotent (use IF NOT EXISTS) because a failure keeps earlier statements applied');
  }
  return violations;
}

// AUD-C2-013: the file-level checks above do not prove EVERY statement is
// idempotent — a non-transactional file runs in autocommit, so a failure
// keeps earlier statements applied and the retry must not fail or double-
// apply. Validate each split statement against this whitelist of known-
// idempotent forms; anything else must opt out explicitly in the header.
const IDEMPOTENT_STATEMENT_FORMS: RegExp[] = [
  /\bCREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\b/i,
  /\bCREATE\s+OR\s+REPLACE\s+FUNCTION\b/i,
  /\bCREATE\s+OR\s+REPLACE\s+VIEW\b/i,
  /\bALTER\s+TABLE\b[\s\S]*\b(ADD|DROP|ALTER)\s+(COLUMN\s+)?IF\s+(NOT\s+)?EXISTS\b/i,
  /^\s*COMMENT\s+ON\b/i,
  // AUD-C3-001: role/function grants are naturally idempotent (the legacy
  // ledger proves the pattern: 055/060/069).
  /\b(GRANT|REVOKE)\b[\s\S]*\bON\s+(FUNCTION|TABLE|SCHEMA)\b/i
];

export function nonTransactionalStatementViolations(statements: string[]): string[] {
  const violations: string[] = [];
  for (const stmt of statements) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    if (!IDEMPOTENT_STATEMENT_FORMS.some((re) => re.test(trimmed))) {
      violations.push(
        'statement is not in the idempotent whitelist: ' +
          trimmed.replace(/\s+/g, ' ').slice(0, 90) +
          '… — add "-- migrate: non-transactional-statement-exempt <reason>" to the file header for a conscious decision'
      );
    }
  }
  return violations;
}

// DB-012: split a non-transactional file into individual statements so each
// runs in its own autocommit batch. Postgres wraps a multi-statement simple
// query in ONE implicit transaction, which CREATE INDEX CONCURRENTLY cannot
// run inside (25001 PreventInTransactionBlock) — and after an embedded COMMIT
// the server starts a NEW implicit transaction for the remaining statements,
// so explicit transaction control cannot rescue a shared batch either. The
// only correct execution is one statement per client.query() call. The
// splitter understands '...' literals (with '' escapes), -- line comments,
// /* */ block comments, and $tag$...$tag$ dollar-quoted bodies (DO blocks).
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let cur = '';
  let inDollar = false;
  let dollarTag = '';
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineComment) {
      cur += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      cur += ch;
      if (ch === '*' && next === '/') {
        cur += next;
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (inDollar) {
      cur += ch;
      if (ch === '$' && sql.startsWith(dollarTag, i)) {
        // ch already appended the leading '$'; add the rest of the tag.
        cur += dollarTag.slice(1);
        i += dollarTag.length - 1;
        inDollar = false;
      }
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") {
        if (next === "'") {
          cur += next;
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      cur += ch + next;
      i++;
      inLineComment = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      cur += ch + next;
      i++;
      inBlockComment = true;
      continue;
    }
    if (ch === "'") {
      cur += ch;
      inSingle = true;
      continue;
    }
    if (ch === '$') {
      const m = sql.slice(i).match(/^\$[A-Za-z_0-9]*\$/);
      if (m) {
        dollarTag = m[0];
        cur += dollarTag;
        i += dollarTag.length - 1;
        inDollar = true;
        continue;
      }
    }
    if (ch === ';') {
      if (cur.trim()) statements.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) statements.push(cur.trim());
  return statements;
}

// Checks for NEW migrations (prefix >= EXPAND_CONTRACT_FROM). Heuristic,
// file-level analysis: authors must comply or opt out explicitly.
export function expandContractViolations(sql: string): string[] {
  const violations: string[] = [];
  const hasAddCheck = /\bADD\s+CONSTRAINT\s+[^\s(,]+?\s+CHECK\s*\(/i.test(sql);
  if (hasAddCheck && !/\bNOT\s+VALID\b/i.test(sql)) {
    violations.push('ADD CONSTRAINT ... CHECK must be added NOT VALID (the full-table scan must not hold ACCESS EXCLUSIVE)');
  }
  if (hasAddCheck && !/\bVALIDATE\s+CONSTRAINT\b/i.test(sql)) {
    violations.push('a NOT VALID CHECK constraint must be enforced with VALIDATE CONSTRAINT in the same file');
  }
  if (/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i.test(sql) && !/\bCONCURRENTLY\b/i.test(sql)) {
    violations.push('index builds must use CREATE INDEX CONCURRENTLY (with the "-- migrate: non-transactional" header marker)');
  }
  if (/\bCONCURRENTLY\b/i.test(sql) && !isNonTransactional(sql)) {
    violations.push('CREATE INDEX CONCURRENTLY cannot run in a transaction — add the "-- migrate: non-transactional" header marker');
  }
  return violations;
}

export function parseLockTimeoutMs(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_LOCK_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 2_147_483_000) {
    throw new Error('MIGRATE_LOCK_TIMEOUT must be a non-negative integer of milliseconds (max 2147483000), got: ' + raw);
  }
  return n;
}

export function parseLockRetries(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_LOCK_RETRIES;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 60) {
    throw new Error('MIGRATE_LOCK_RETRIES must be an integer between 0 and 60, got: ' + raw);
  }
  return n;
}

// 1s, 2s, 4s, ... capped at 30s between lock-timeout retries.
export function nextBackoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 30_000);
}

export function isLockTimeoutError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === LOCK_NOT_AVAILABLE;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  // AUD-C2-014: a ledger version whose file was DELETED on disk silently
  // skipped checksum verification before — deleting a migration file is as
  // serious as editing one (fresh databases diverge from upgraded ones).
  // Only an explicit allowlist entry permits a deletion.
  const deletedLedgerAllowlist = new Set(['002_dev_setup.sql']);
  const deletedFromLedger: string[] = [];
  for (const [version, storedChecksum] of applied.entries()) {
    if (!fileSet.has(version)) {
      if (!deletedLedgerAllowlist.has(version)) {
        deletedFromLedger.push(version);
      }
      continue;
    }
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

  if (deletedFromLedger.length > 0) {
    throw new Error(
      `Applied migration file(s) deleted from disk: ${deletedFromLedger.join(', ')}. ` +
        `Migration files are append-only; add a conscious entry to deletedLedgerAllowlist in scripts/migrate.ts if a deletion is ever justified.`,
    );
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Migration checksum drift detected for: ${mismatches.join(', ')}. ` +
        `Never edit applied migrations; run with "migrate:super -- --reconcile-checksums" to reconcile intentional drift.`,
    );
  }

  return applied;
}

// DB-012: apply one migration file atomically, failing fast on lock
// contention and retrying with exponential backoff.
async function applyInTransaction(
  client: Client,
  file: string,
  sql: string,
  checksum: string,
  lockTimeoutMs: number,
  lockRetries: number
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query(sql);
      await client.query(
        `INSERT INTO schema_migrations (version, checksum, applied_at)
         VALUES ($1, $2, now())
         ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
        [file, checksum]
      );
      await client.query('COMMIT');
      console.log('applied ' + file);
      return;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (isLockTimeoutError(err) && attempt < lockRetries) {
        const waitMs = nextBackoffMs(attempt);
        console.warn(
          `${file}: lock_timeout after ${lockTimeoutMs}ms — retrying in ${waitMs}ms (attempt ${attempt + 1}/${lockRetries})`
        );
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
}

// DB-012: apply a non-transactional migration (CREATE INDEX CONCURRENTLY).
async function applyNonTransactional(
  client: Client,
  file: string,
  sql: string,
  checksum: string,
  lockTimeoutMs: number,
  lockRetries: number
): Promise<void> {
  // AUD-C2-013 / AUD-C3-001: statement-level idempotency gate (autocommit +
  // retry safety). Scoped to NEW files only (074+), mirroring the expand/
  // contract new-files-only convention: the proven legacy ledger (047/055/
  // 060/069 are idempotent by design but predate the whitelist) keeps its
  // semantics, while every future non-transactional file is enforced. The
  // header escape remains available for conscious decisions.
  const fileVersion = parseInt(file.slice(0, 3), 10);
  const enforceStatementGate = Number.isFinite(fileVersion) && fileVersion >= 74;
  if (enforceStatementGate && !sql.includes('-- migrate: non-transactional-statement-exempt')) {
    const stmtViolations = nonTransactionalStatementViolations(splitSqlStatements(sql));
    if (stmtViolations.length > 0) {
      throw new Error(
        file + ' non-transactional statement(s) fail the idempotency whitelist:\n' +
          stmtViolations.map((v) => '  - ' + v).join('\n')
      );
    }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await client.query(`SET lock_timeout = '${lockTimeoutMs}ms'`);
      // DB-012: one statement per batch — a shared batch would run inside
      // an implicit transaction and CONCURRENTLY would fail with 25001.
      for (const stmt of splitSqlStatements(sql)) {
        await client.query(stmt);
      }
      await client.query('RESET lock_timeout');
      await client.query(
        `INSERT INTO schema_migrations (version, checksum, applied_at)
         VALUES ($1, $2, now())
         ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
        [file, checksum]
      );
      console.log('applied ' + file + ' (non-transactional)');
      return;
    } catch (err) {
      await client.query('RESET lock_timeout').catch(() => undefined);
      if (isLockTimeoutError(err) && attempt < lockRetries) {
        const waitMs = nextBackoffMs(attempt);
        console.warn(
          `${file}: lock_timeout after ${lockTimeoutMs}ms — retrying in ${waitMs}ms (attempt ${attempt + 1}/${lockRetries}; file must be idempotent)`
        );
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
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
  const lockTimeoutMs = parseLockTimeoutMs(process.env.MIGRATE_LOCK_TIMEOUT);
  const lockRetries = parseLockRetries(process.env.MIGRATE_LOCK_RETRIES);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    // DB-012: serialize concurrent migrate runs (retry loops and the
    // checksum ledger must not interleave). Session lock — released
    // automatically when the connection closes.
    await client.query(`SELECT pg_advisory_lock(hashtextextended('clothmarket_migrate_run', 0))`);
    const applied = await ensureLedger(client, dir, allFiles);
    for (const file of files) {
      if (applied.has(file)) {
        console.log('skipped ' + file + ' (already in schema_migrations)');
        continue;
      }
      const sql = readFileSync(join(dir, file), 'utf8');
      const checksum = sha256(sql);

      // DB-012: expand/contract checks apply to NEW migrations only —
      // applied files are skipped above, and files < 041 keep their
      // legacy semantics on fresh provisions.
      const prefix = parseInt(file.slice(0, 3), 10);
      if (prefix >= EXPAND_CONTRACT_FROM && !isExpandContractExempt(sql)) {
        const violations = expandContractViolations(sql);
        if (violations.length > 0) {
          throw new Error(
            file + ' violates the expand/contract discipline (DB-012):\n' +
              violations.map((v) => '  - ' + v).join('\n') +
              '\n  Comply, or add "-- migrate: expand-contract-exempt <reason>" to the file header as an explicit decision.'
          );
        }
      }

      if (isNonTransactional(sql)) {
        const violations = nonTransactionalViolations(sql);
        if (violations.length > 0) {
          throw new Error(
            file + ' is marked non-transactional but:\n' + violations.map((v) => '  - ' + v).join('\n')
          );
        }
        await applyNonTransactional(client, file, sql, checksum, lockTimeoutMs, lockRetries);
        continue;
      }
      await applyInTransaction(client, file, sql, checksum, lockTimeoutMs, lockRetries);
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
