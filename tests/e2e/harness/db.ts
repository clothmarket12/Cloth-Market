import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

export interface EphemeralDatabase {
  dbName: string;
  appUrl: string;
  superUrl: string;
}

export interface OtpChallengeRow {
  phone: string;
  purpose: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  createdAt: string;
}

export interface TenantStatusRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  deletedAt: string | null;
}

const EPHEMERAL_DB_NAME_RE = /^[a-z_][a-z0-9_]*$/;
const VALID_PG_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export function getRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let current = path.resolve(here, '..', '..');
  for (let i = 0; i < 6; i += 1) {
    if (
      fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) ||
      fs.existsSync(path.join(current, 'apps', 'api', 'scripts', 'migrate.ts'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(here, '..', '..', '..');
}

export function normalizePhoneLocal(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('+923') && digits.length === 13) return `0${digits.slice(3)}`;
  if (digits.startsWith('00923') && digits.length === 14) return `0${digits.slice(4)}`;
  if (digits.startsWith('923') && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('3') && digits.length === 10) return `0${digits}`;
  return digits;
}

export function redactUrlCredentials(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) parsed.password = '***';
    if (parsed.username) parsed.username = '***';
    return parsed.toString();
  } catch {
    return '<redacted-url>';
  }
}

export function loadRootEnv(repoRoot = getRepoRoot()): Record<string, string> {
  const envPath = path.join(repoRoot, '.env');
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return parsed;

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) parsed[key] = value;
  }
  return parsed;
}

export function resolveDbUrls(repoRoot = getRepoRoot()): { baseAppUrl: string; baseSuperUrl: string } {
  const fileEnv = loadRootEnv(repoRoot);
  const baseAppUrl =
    process.env.DATABASE_URL ||
    fileEnv.DATABASE_URL ||
    'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
  const baseSuperUrl =
    process.env.PG_SUPER_URL ||
    fileEnv.PG_SUPER_URL ||
    baseAppUrl;
  return { baseAppUrl, baseSuperUrl };
}

function replaceDbInUrl(baseUrl: string, dbName: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function replaceUrlCredentials(baseUrl: string, username: string, password: string): string {
  const url = new URL(baseUrl);
  url.username = username;
  url.password = password;
  return url.toString();
}

export async function withSuperPool<T>(superUrl: string, fn: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: superUrl, max: 4 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

export function buildMigrateCommand(
  repoRoot: string,
  tsNodeExists?: boolean
): { command: string; args: string[]; apiDir: string; migrateScript: string } {
  const apiDir = path.join(repoRoot, 'apps', 'api');
  const tsNodeBin = path.join(apiDir, 'node_modules', 'ts-node', 'dist', 'bin.js');
  const migrateScript = path.join(apiDir, 'scripts', 'migrate.ts');
  const hasTsNode = tsNodeExists ?? fs.existsSync(tsNodeBin);

  const command = hasTsNode ? process.execPath : 'pnpm';
  const args = hasTsNode
    ? [tsNodeBin, migrateScript, '--super']
    : ['exec', 'ts-node', 'scripts/migrate.ts', '--super'];

  return { command, args, apiDir, migrateScript };
}

async function runMigrateSuper(repoRoot: string, appUrl: string, superUrl: string): Promise<void> {
  const { command, args, apiDir, migrateScript } = buildMigrateCommand(repoRoot);

  if (!fs.existsSync(migrateScript)) {
    throw new Error(`Migration script not found at ${migrateScript}`);
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: apiDir,
      shell: process.platform === 'win32' && command === 'pnpm',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DATABASE_URL: appUrl,
        PG_SUPER_URL: superUrl
      }
    });

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      reject(new Error(`Failed to spawn migrate.ts: ${err.message}`));
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const sanitizedErr = stderr.replace(/postgres(ql)?:\/\/[^\s'"]+/gi, '<redacted-db-url>');
        reject(
          new Error(
            `migrate.ts --super exited with code ${code}.\nStdout tail:\n${stdout.slice(-1000)}\nStderr:\n${sanitizedErr.slice(-1000)}`
          )
        );
      }
    });
  });
}

/**
 * Provisions an isolated ephemeral PostgreSQL database for the E2E run,
 * owned by the `clothmarket` role (if present) and migrated via `migrate.ts --super`.
 *
 * qa-04 / Phase 6 item 6.20: when E2E_APP_ROLE is set, the returned appUrl
 * connects as that least-privilege role instead of a super-capable role.
 * The migration run itself keeps the UNCHANGED URLs: migration 070 creates
 * the role mid-run and pre-070 migrations must apply as a super-capable
 * role. Afterwards the super connection sets the role's login password
 * (out-of-band, never in SQL) and makes it the database owner, and the app
 * URL credentials are swapped to the role. Without the env vars the
 * behavior is unchanged from the previous flow.
 */
export async function createEphemeralDatabase(prefix = 'clothmarket_e2e'): Promise<EphemeralDatabase> {
  // SYS3-TST-002: in CI the least-privilege RLS/GRANT gate must actually run.
  // A missing E2E_APP_ROLE silently downgrades the ephemeral app connection to
  // a super-capable role, which skips every negative check while the job stays
  // green. Fail loudly instead of degrading the gate.
  if (process.env.CI && !process.env.E2E_APP_ROLE) {
    throw new Error(
      'E2E_APP_ROLE must be set when running in CI: without it the ephemeral app connection ' +
        'downgrades to a super-capable role and the least-privilege RLS/GRANT gate silently skips.'
    );
  }

  const repoRoot = getRepoRoot();
  const { baseAppUrl, baseSuperUrl } = resolveDbUrls(repoRoot);
  const maintenanceUrl = replaceDbInUrl(baseSuperUrl, 'postgres');

  const safePrefix = prefix.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const stamp = Date.now().toString(36);
  const rand = randomBytes(3).toString('hex');
  const dbName = `${safePrefix}_${stamp}_${rand}`;

  // SYS2-TST-004: any safe prefix is valid (e2e, console-smoke, ...) —
  // enforce the PG identifier shape plus the 63-byte name limit.
  if (!EPHEMERAL_DB_NAME_RE.test(dbName) || dbName.length > 63) {
    throw new Error(`Invalid ephemeral database name generated: ${dbName}`);
  }

  let hasAppRole = false;
  await withSuperPool(maintenanceUrl, async (pool) => {
    const roleRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = 'clothmarket') AS exists`
    );
    hasAppRole = Boolean(roleRes.rows[0]?.exists);

    let owner = 'postgres';
    if (hasAppRole) {
      owner = 'clothmarket';
    } else {
      const currentRes = await pool.query<{ current_user: string }>('SELECT current_user');
      const currentUser = currentRes.rows[0]?.current_user;
      if (currentUser && VALID_PG_IDENT_RE.test(currentUser)) {
        owner = currentUser;
      }
    }

    await pool.query(`CREATE DATABASE "${dbName}" OWNER "${owner}"`);
  });

  const superUrl = replaceDbInUrl(baseSuperUrl, dbName);
  let appUrl = hasAppRole ? replaceDbInUrl(baseAppUrl, dbName) : superUrl;

  const appRole = process.env.E2E_APP_ROLE;
  const appRolePassword = process.env.E2E_APP_ROLE_PASSWORD;

  try {
    await runMigrateSuper(repoRoot, appUrl, superUrl);
    await provisionE2ePlatformAdmin(superUrl);

    if (appRole) {
      if (!appRolePassword) {
        throw new Error(
          'E2E_APP_ROLE_PASSWORD must be set when E2E_APP_ROLE is set ' +
            '(the app role password is provisioned out-of-band via ALTER ROLE, never in SQL)'
        );
      }
      if (!VALID_PG_IDENT_RE.test(appRole)) {
        throw new Error(`Invalid E2E_APP_ROLE identifier: ${appRole}`);
      }
      const escapedPassword = appRolePassword.replace(/'/g, "''");
      await withSuperPool(superUrl, async (pool) => {
        await pool.query(`ALTER ROLE "${appRole}" LOGIN PASSWORD '${escapedPassword}'`);
        await pool.query(`ALTER DATABASE "${dbName}" OWNER TO "${appRole}"`);
      });
      appUrl = replaceUrlCredentials(appUrl, appRole, appRolePassword);
    }
  } catch (err) {
    try {
      await dropEphemeralDatabase(dbName, baseSuperUrl);
    } catch {
      // Best-effort cleanup of half-migrated ephemeral database
    }
    throw new Error(
      `Failed initializing ephemeral database ${dbName} (${redactUrlCredentials(superUrl)}): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  return { dbName, appUrl, superUrl };
}

/**
 * Terminates connections ONLY to `dbName` and drops the ephemeral database.
 */
export const E2E_PLATFORM_ADMIN_PHONE = '+923000000000';
// RFC 6238 test-vector secret so harness TOTP codes are deterministic.
export const E2E_PLATFORM_ADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

/**
 * DB-001: migrations no longer seed a platform admin. The tier1/tier4 suites
 * log in as the platform admin via loginAdmin() (harness/auth.ts), so the
 * ephemeral database provisions that account here - the same out-of-band
 * flow scripts/admin.ts performs - with a fixed pending TOTP secret. The
 * first login confirms it (verify gate in auth.controller.ts); the secret
 * value is unchanged by confirmation, so later logins use the same code.
 */
export async function provisionE2ePlatformAdmin(superUrl: string): Promise<void> {
  await withSuperPool(superUrl, async (pool) => {
    await pool.query(
      `INSERT INTO users (id, phone, name, status, is_platform_admin, pending_totp_secret)
       VALUES (gen_random_uuid(), $1, 'E2E Platform Admin', 'active', true, $2)
       ON CONFLICT (phone) DO UPDATE
         SET is_platform_admin = true,
             status = 'active'::user_status,
             pending_totp_secret = CASE
               WHEN users.totp_secret IS NULL AND users.pending_totp_secret IS NULL
               THEN EXCLUDED.pending_totp_secret
               ELSE users.pending_totp_secret
             END,
             updated_at = now()`,
      [E2E_PLATFORM_ADMIN_PHONE, E2E_PLATFORM_ADMIN_TOTP_SECRET]
    );
  });
}

export async function dropEphemeralDatabase(dbName: string, baseSuperUrl?: string): Promise<void> {
  if (!EPHEMERAL_DB_NAME_RE.test(dbName)) {
    throw new Error(`Refusing to drop non-ephemeral database: ${dbName}`);
  }
  const resolvedSuperUrl = baseSuperUrl || resolveDbUrls().baseSuperUrl;
  const maintenanceUrl = replaceDbInUrl(resolvedSuperUrl, 'postgres');

  await withSuperPool(maintenanceUrl, async (pool) => {
    await pool.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName]
    );
    await pool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  });
}

export async function fetchLatestOtp(
  superUrl: string,
  phone: string,
  purpose?: string
): Promise<OtpChallengeRow | null> {
  const normalized = normalizePhoneLocal(phone);
  return withSuperPool(superUrl, async (pool) => {
    const query = purpose
      ? `SELECT phone, purpose, code_hash, expires_at::text, attempts, created_at::text
         FROM otp_challenges
         WHERE (phone = $1 OR phone = $2) AND purpose = $3
         ORDER BY created_at DESC
         LIMIT 1`
      : `SELECT phone, purpose, code_hash, expires_at::text, attempts, created_at::text
         FROM otp_challenges
         WHERE (phone = $1 OR phone = $2)
         ORDER BY created_at DESC
         LIMIT 1`;
    const params = purpose ? [normalized, phone, purpose] : [normalized, phone];
    const res = await pool.query<{
      phone: string;
      purpose: string;
      code_hash: string;
      expires_at: string;
      attempts: number;
      created_at: string;
    }>(query, params);
    const row = res.rows[0];
    if (!row) return null;
    return {
      phone: row.phone,
      purpose: row.purpose,
      codeHash: row.code_hash,
      expiresAt: row.expires_at,
      attempts: Number(row.attempts),
      createdAt: row.created_at
    };
  });
}

/**
 * The JWT secret every harness-spawned API uses by default (startApiServer
 * sets it unless overridden). OTP challenge seeding must derive the SAME
 * keyed-HMAC the API verifies against, so the default lives here (shared by
 * servers.ts) rather than being duplicated.
 */
export const E2E_TEST_JWT_SECRET = 'e2e-test-jwt-secret-key-at-least-32-chars-long';

// DB-018 (6.33): OTP code hashes are keyed HMACs — mirror otp.service.ts's
// derivation exactly (domain-separated key from JWT_SECRET, binding phone +
// purpose + code) so seeded challenges verify against the real service.
function otpHashKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('cm_otp_hmac_v1').digest();
}

export function hashOtpForVerify(phone: string, purpose: string, code: string): string {
  const secret = process.env.JWT_SECRET ?? E2E_TEST_JWT_SECRET;
  return createHmac('sha256', otpHashKey(secret)).update(`${phone}:${purpose}:${code}`).digest('hex');
}

/**
 * Seeds a known OTP challenge row via superuser SQL (useful for testing
 * NODE_ENV=production where `devCode` is omitted from `/auth/otp/request`).
 */
export async function seedOtpChallenge(
  superUrl: string,
  phone: string,
  purpose: string,
  code: string
): Promise<void> {
  const normalized = normalizePhoneLocal(phone);
  const codeHash = hashOtpForVerify(normalized, purpose, code);
  await withSuperPool(superUrl, async (pool) => {
    await pool.query(
      `INSERT INTO otp_challenges (phone, purpose, code_hash, expires_at, attempts, created_at)
       VALUES ($1, $2, $3, now() + interval '5 minutes', 0, now())
       ON CONFLICT (phone, purpose) DO UPDATE
         SET code_hash = EXCLUDED.code_hash,
             expires_at = EXCLUDED.expires_at,
             attempts = 0,
             created_at = now()`,
      [normalized, purpose, codeHash]
    );
  });
}

export async function clearOtpRateLimits(superUrl: string, phone?: string): Promise<void> {
  await withSuperPool(superUrl, async (pool) => {
    if (phone) {
      const normalized = normalizePhoneLocal(phone);
      await pool.query(`DELETE FROM otp_rate_windows WHERE phone = $1 OR phone = $2`, [normalized, phone]);
      await pool.query(`DELETE FROM otp_challenges WHERE phone = $1 OR phone = $2`, [normalized, phone]);
    } else {
      await pool.query(`DELETE FROM otp_rate_windows`);
      await pool.query(`DELETE FROM otp_challenges`);
    }
  });
}

export async function getTenantStatus(superUrl: string, slugOrId: string): Promise<TenantStatusRow | null> {
  return withSuperPool(superUrl, async (pool) => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(slugOrId);
    const res = await pool.query<{
      id: string;
      slug: string;
      name: string;
      status: string;
      deleted_at: string | null;
    }>(
      isUuid
        ? `SELECT id::text, slug, name, status::text, deleted_at::text FROM tenants WHERE id = $1::uuid LIMIT 1`
        : `SELECT id::text, slug, name, status::text, deleted_at::text FROM tenants WHERE slug = $1 LIMIT 1`,
      [slugOrId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      status: row.status,
      deletedAt: row.deleted_at
    };
  });
}
