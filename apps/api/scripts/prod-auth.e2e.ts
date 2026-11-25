// Production-auth path E2E (cycle-5 QA): proves the real Bearer/JWT flow with
// NO dev headers. Boots the API in-process with DEV_AUTH_ENABLED=false, then:
//   1. requests a login OTP for a migrated tenant user,
//   2. seeds the OTP challenge in PostgreSQL with a known code (the SMS
//      gateway is a console-only adapter seam — SRS open question #2 — so the
//      challenge is seeded exactly like tests/e2e/harness/auth.ts does),
//   3. verifies the OTP and receives access/refresh JWTs,
//   4. calls a protected endpoint with the Bearer token (200),
//   5. proves the same endpoint is rejected without a token (401),
//   6. rotates the refresh token.
//
// Requires a migrated database with seed user '+923001112222' (migration 023).
// Run: pnpm test:prod-auth
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { createServer as createNetServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { AppModule } from '../src/app.module';
import { ProblemFilter } from '../src/common/http/problem.filter';
import { normalizePhone } from '@clothmarket/shared';
import { Client } from 'pg';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const PHONE = process.env.PROD_AUTH_PHONE ?? '+923001112222';
const PHONE_LOCAL = normalizePhone(PHONE);
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
const SUPER_URL = process.env.PG_SUPER_URL;

function hashOtpCode(code: string): string {
  return createHash('sha256').update('cm_otp_v1:' + code).digest('hex');
}

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    passed += 1;
    console.log('  ✓ ' + name);
  } else {
    failed += 1;
    console.log('  ✗ ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 200) : ''));
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('no port'));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
  });
}

async function main(): Promise<void> {
  // Must be set BEFORE AppModule import-time env reads take effect (load-env
  // does not override already-set values).
  process.env.NODE_ENV = 'development';
  process.env.DEV_AUTH_ENABLED = 'false';
  process.env.JWT_SECRET = process.env.JWT_SECRET ?? randomBytes(32).toString('hex');
  process.env.CORS_ORIGINS = 'http://localhost:3001';

  // Clear rate-limit state for the test phone so repeated runs stay green.
  const db = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await db.connect();
  try {
    const rows = await db.query('SELECT phone FROM users WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
    check('seed user exists (migration 023)', rows.rowCount === 1, rows.rowCount);
    if (rows.rowCount !== 1) return;
    await db.query('DELETE FROM otp_rate_windows WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
    await db.query('DELETE FROM otp_challenges WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
  } finally {
    await db.end();
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  const port = await freePort();
  await app.listen(port, '127.0.0.1');
  const BASE = `http://127.0.0.1:${port}/api/v1`;

  try {
    // 1. Request OTP — no dev headers anywhere in this script.
    const reqRes = await fetch(BASE + '/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: PHONE, purpose: 'login' })
    });
    const reqJson = await reqRes.json().catch(() => ({}));
    check('otp/request 201 without dev headers', reqRes.status === 201, reqRes.status);
    check('otp/request does not leak devCode', !reqJson.devCode, reqJson);

    // 2. Seed the challenge with a known code (mirrors tests/e2e/harness/auth.ts;
    //    the SMS gateway is a console-only seam — SRS open question #2).
    const code = '654321';
    const seeded = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await seeded.connect();
    try {
      await seeded.query(
        `INSERT INTO otp_challenges (phone, purpose, code_hash, expires_at, attempts, created_at)
         VALUES ($1, $2, $3, now() + interval '5 minutes', 0, now())
         ON CONFLICT (phone, purpose) DO UPDATE
           SET code_hash = EXCLUDED.code_hash,
               expires_at = EXCLUDED.expires_at,
               attempts = 0,
               created_at = now()`,
        [PHONE_LOCAL, 'login', hashOtpCode(code)]
      );
    } finally {
      await seeded.end();
    }

    // 3. Verify OTP → real JWTs minted from server-side identity.
    const verifyRes = await fetch(BASE + '/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: PHONE, purpose: 'login', code })
    });
    const verifyJson = await verifyRes.json().catch(() => ({}));
    check('otp/verify 201', verifyRes.status === 201, verifyRes.status);
    check('access_token issued', typeof verifyJson.access_token === 'string', verifyJson);
    check('refresh_token issued', typeof verifyJson.refresh_token === 'string', verifyJson);
    check('identity resolved server-side (tenant claim)', !!verifyJson.user?.tenant_id, verifyJson.user);

    const access = verifyJson.access_token as string;
    const refresh = verifyJson.refresh_token as string;

    // 4. Bearer-protected endpoint works with the token.
    const pinRes = await fetch(BASE + '/auth/pin/status', {
      headers: { Authorization: 'Bearer ' + access }
    });
    check('protected endpoint 200 with Bearer token', pinRes.status === 200, pinRes.status);

    // 5. Same endpoint rejects anonymous callers (dev headers are disabled).
    const anonRes = await fetch(BASE + '/auth/pin/status');
    check('protected endpoint 401 without token', anonRes.status === 401, anonRes.status);

    // 6. Refresh rotation.
    const refRes = await fetch(BASE + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh })
    });
    const refJson = await refRes.json().catch(() => ({}));
    check('refresh 200/201 and new access token', (refRes.status === 200 || refRes.status === 201) && typeof refJson.access_token === 'string', refRes.status);
  } finally {
    await app.close();
  }
}

void main()
  .then(() => {
    console.log(`=== prod-auth: ${passed} passed, ${failed} failed ===`);
    process.exitCode = failed > 0 || passed === 0 ? 1 : 0;
  })
  .catch((err) => {
    console.error('prod-auth failed:', err);
    process.exitCode = 1;
  });
