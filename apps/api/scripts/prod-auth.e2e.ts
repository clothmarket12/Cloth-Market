// Production-auth path E2E (cycle-5 QA): proves the real Bearer/JWT flow with
// NO dev headers. Boots the API in-process with DEV_AUTH_ENABLED=false, then:
//   1. requests a login OTP for a migrated tenant user,
//   2. seeds the OTP challenge in PostgreSQL with a known code (the SMS
//      gateway is a console-only adapter seam — SRS open question #2 — so the
//      challenge is seeded exactly like tests/e2e/harness/auth.ts does),
//   3. verifies the OTP and receives access/refresh JWTs,
//   4. calls a protected endpoint with the Bearer token (200),
//   5. proves the same endpoint is rejected without a token (401),
//   6. rotates the refresh token,
//   6c. proves token-lifecycle negatives (qa-18): old-token reuse, DB-side
//       expiry beating the in-memory map, forged-signature / expired / garbage
//       access tokens, and elevation-purpose tokens on session endpoints.
//
// Requires a migrated database with seed user '+923001112222' (migration 023).
// Run: pnpm test:prod-auth
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { createServer as createNetServer } from 'node:net';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
// qa-15: AppModule is imported DYNAMICALLY after the env block below —
// app.module.ts reads JWT_SECRET at module evaluation time, so a static
// import here would sign tokens with the dev fallback secret.
import { ProblemFilter } from '../src/common/http/problem.filter';
import { normalizePhone } from '@clothmarket/shared';
import { Client } from 'pg';
import { recordFailure } from './lib/failure-dump';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const PHONE = process.env.PROD_AUTH_PHONE ?? '+923001112222';
const PHONE_LOCAL = normalizePhone(PHONE);
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
const SUPER_URL = process.env.PG_SUPER_URL;

// DB-018 (6.33): OTP code hashes are keyed HMACs — mirror otp.service.ts's
// derivation exactly (domain-separated key from JWT_SECRET, binding phone +
// purpose + code) so seeded challenges verify against the real service.
function hashOtpCode(phone: string, purpose: string, code: string): string {
  const secret = process.env.JWT_SECRET ?? 'dev-secret-change-me-at-least-32-chars-long';
  const key = createHmac('sha256', secret).update('cm_otp_hmac_v1').digest();
  return createHmac('sha256', key).update(`${phone}:${purpose}:${code}`).digest('hex');
}

// qa-18: mirrors AuthService.issueRefreshToken's token_hash computation
// (sha256 of 'cm_rt_v1:' + rawToken) so the DB-side expiry check can target
// the new refresh token's refresh_sessions row directly.
function hashRefresh(token: string): string {
  return createHash('sha256').update('cm_rt_v1:' + token).digest('hex');
}

// AUD-C4-008: generate the current RFC 6238 code for a base32 secret so the
// re-enroll section can prove possession of a seeded ACTIVE factor.
function totpCodeFor(secret: string, stepOffset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 30000) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const num =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(num % 1000000).padStart(6, '0');
}

function decodeJwt(token: string | undefined): Record<string, unknown> | null {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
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
    recordFailure('prod-auth.e2e', name, detail !== undefined ? JSON.stringify(detail).slice(0, 1000) : '');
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
  // SYS2-SF-001: also resolve the seed user's approved shop slug for the
  // public checkout-status probe (bypassed tenant auth, like other /s/ routes).
  let probeSlug: string | null = null;
  const db = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await db.connect();
  try {
    const rows = await db.query('SELECT phone FROM users WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
    check('seed user exists (migration 023)', rows.rowCount === 1, rows.rowCount);
    if (rows.rowCount !== 1) return;
    const slugRows = await db.query(
      `SELECT t.slug FROM users u
         JOIN role_assignments ra ON ra.user_id = u.id
         JOIN tenants t ON t.id = ra.tenant_id
        WHERE (u.phone = $1 OR u.phone = $2) AND t.status = 'approved' AND t.deleted_at IS NULL
        LIMIT 1`,
      [PHONE, PHONE_LOCAL]
    );
    probeSlug = slugRows.rows[0]?.slug ?? null;
    await db.query('DELETE FROM otp_rate_windows WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
    await db.query('DELETE FROM otp_challenges WHERE phone = $1 OR phone = $2', [PHONE, PHONE_LOCAL]);
  } finally {
    await db.end();
  }

  const mod = await import('../src/app.module');
  const app = await NestFactory.create<NestExpressApplication>(mod.AppModule as any);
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
        [PHONE_LOCAL, 'login', hashOtpCode(PHONE_LOCAL, 'login', code)]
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
    // dash-21: the verify response carries the full multi-membership contract.
    const memberships = Array.isArray(verifyJson.user?.memberships) ? verifyJson.user.memberships : [];
    check('verify returns memberships[] containing the active tenant', memberships.length > 0 && memberships.some((m: { tenantId?: string }) => m.tenantId === verifyJson.user?.tenant_id), memberships);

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

    // 5b. SYS2-SF-001: the storefront checkout-status probe is public (no
    // dev headers) and reads like the other /s/:slug routes.
    if (probeSlug) {
      const probeRes = await fetch(`${BASE}/s/${probeSlug}/checkout/${randomUUID()}/status`);
      const probeJson = await probeRes.json().catch(() => ({}));
      check(
        'public checkout-status probe: 200 without auth, not_found for an unused key',
        probeRes.status === 200 && probeJson.status === 'not_found' && probeJson.completed === false,
        { status: probeRes.status, body: probeJson }
      );
      const overlong = await fetch(`${BASE}/s/${probeSlug}/checkout/${'x'.repeat(200)}/status`);
      check('public checkout-status probe: over-long key is 400 (not an error 500)', overlong.status === 400, overlong.status);
    } else {
      console.log('  · checkout-status probe skipped (no approved seed tenant)');
    }

    // 6. Refresh rotation.
    const refRes = await fetch(BASE + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh })
    });
    const refJson = await refRes.json().catch(() => ({}));
    check('refresh 200/201 and new access token', (refRes.status === 200 || refRes.status === 201) && typeof refJson.access_token === 'string', refRes.status);

    // 6c. qa-18 (6.17): token-lifecycle NEGATIVES — reused, DB-expired, forged,
    // expired, garbage and wrong-purpose tokens must all be rejected.
    // (a) Reusing the OLD (already-rotated) refresh token must 401: its DB row
    // is revoked and the DB is authoritative (rotateRefreshToken hardening).
    const reuseRes = await fetch(BASE + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh })
    });
    const reuseJson = await reuseRes.json().catch(() => ({}));
    check(
      'old (rotated) refresh token reuse → 401 REFRESH_REUSED (family revoked)',
      reuseRes.status === 401 && reuseJson.code === 'REFRESH_REUSED',
      [reuseRes.status, reuseJson.code]
    );

    // (b) DB-side expiry must win over the in-memory map: expire the NEW
    // refresh token's session row directly in PostgreSQL, then try to rotate
    // it. The in-memory entry is still within its 30 days, so this check
    // proves the rotateRefreshToken hardening (DB authoritative when
    // reachable; zero-row success ⇒ 401, no in-memory fallback).
    const newRefresh = refJson.refresh_token as string;
    const expirer = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await expirer.connect();
    let expiredRowCount = 0;
    try {
      const upd = await expirer.query(
        `UPDATE refresh_sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`,
        [hashRefresh(newRefresh)]
      );
      expiredRowCount = upd.rowCount ?? 0;
    } finally {
      await expirer.end();
    }
    check('DB-side expiry targeted exactly one refresh_sessions row', expiredRowCount === 1, expiredRowCount);
    const expiredRefRes = await fetch(BASE + '/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: newRefresh })
    });
    const expiredRefJson = await expiredRefRes.json().catch(() => ({}));
    check(
      'DB-expired refresh token → 401 REFRESH_REUSED (family revoked; no in-memory fallback)',
      expiredRefRes.status === 401 && expiredRefJson.code === 'REFRESH_REUSED',
      [expiredRefRes.status, expiredRefJson.code]
    );

    // (c) Access token signed with an attacker's secret must be rejected.
    const sessionUserId = verifyJson.user?.id as string;
    const sessionTenantId = verifyJson.user?.tenant_id as string;
    const forgedJwt = new JwtService({ secret: 'attacker-secret-not-the-real-jwt-secret' }).sign({
      sub: sessionUserId,
      tenant_id: sessionTenantId,
      role: 'owner',
      typ: 'access'
    });
    const forgedRes = await fetch(BASE + '/auth/pin/status', { headers: { Authorization: 'Bearer ' + forgedJwt } });
    const forgedJson = await forgedRes.json().catch(() => ({}));
    check(
      'forged-signature access token → 401 AUTH_REQUIRED',
      forgedRes.status === 401 && forgedJson.code === 'AUTH_REQUIRED',
      [forgedRes.status, forgedJson.code]
    );

    // (d) Access token signed with the REAL JWT_SECRET but already expired.
    const expiredAccessJwt = new JwtService({ secret: process.env.JWT_SECRET }).sign({
      sub: sessionUserId,
      tenant_id: sessionTenantId,
      role: 'owner',
      typ: 'access',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const expiredAccessRes = await fetch(BASE + '/auth/pin/status', {
      headers: { Authorization: 'Bearer ' + expiredAccessJwt }
    });
    const expiredAccessJson = await expiredAccessRes.json().catch(() => ({}));
    check(
      'expired access token (real secret) → 401 AUTH_REQUIRED',
      expiredAccessRes.status === 401 && expiredAccessJson.code === 'AUTH_REQUIRED',
      [expiredAccessRes.status, expiredAccessJson.code]
    );

    // (e) A garbage bearer value must be rejected, not crash.
    const garbageRes = await fetch(BASE + '/auth/pin/status', {
      headers: { Authorization: 'Bearer not-a-jwt' }
    });
    const garbageJson = await garbageRes.json().catch(() => ({}));
    check(
      'garbage bearer token → 401 AUTH_REQUIRED',
      garbageRes.status === 401 && garbageJson.code === 'AUTH_REQUIRED',
      [garbageRes.status, garbageJson.code]
    );

    // (f) A validly-signed ELEVATION token is not a session token: pin/status
    // must reject it with TOKEN_SCOPE_INVALID.
    const elevationJwt = new JwtService({ secret: process.env.JWT_SECRET }).sign({
      sub: sessionUserId,
      tenant_id: sessionTenantId,
      role: 'owner',
      typ: 'elevation',
      elev: true
    });
    const elevationRes = await fetch(BASE + '/auth/pin/status', {
      headers: { Authorization: 'Bearer ' + elevationJwt }
    });
    const elevationJson = await elevationRes.json().catch(() => ({}));
    check(
      'elevation-purpose token on a session endpoint → 403 TOKEN_SCOPE_INVALID',
      elevationRes.status === 403 && elevationJson.code === 'TOKEN_SCOPE_INVALID',
      [elevationRes.status, elevationJson.code]
    );

    // 6b. dash-21: a second approved membership + tenant_id hint must win.
    if (SUPER_URL) {
      // Distinct from the e2e suite's TENANT (22222222-…) so the cleanup
      // DELETE below can never destroy e2e data on a shared dev DB.
      const SECOND_TENANT = '22222222-2222-4222-8222-999999999999';
      const code2 = '111222';
      const s = new Client({ connectionString: SUPER_URL });
      await s.connect();
      try {
        await s.query(
          `INSERT INTO tenants (id, name, slug, status)
           VALUES ($1, 'ProdAuth Second Shop', 'prod-auth-second', 'approved')
           ON CONFLICT (id) DO UPDATE SET status = 'approved', deleted_at = NULL`,
          [SECOND_TENANT]
        );
        await s.query(
          `INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
           SELECT id, $2, 'owner', 'active' FROM users WHERE phone = $1 OR phone = $3
           ON CONFLICT DO NOTHING`,
          [PHONE, SECOND_TENANT, PHONE_LOCAL]
        );
        await s.query(
          `INSERT INTO otp_challenges (phone, purpose, code_hash, expires_at, attempts, created_at)
           VALUES ($1, 'login', $2, now() + interval '5 minutes', 0, now())
           ON CONFLICT (phone, purpose) DO UPDATE
             SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0, created_at = now()`,
          [PHONE_LOCAL, hashOtpCode(PHONE_LOCAL, 'login', code2)]
        );
      } finally {
        await s.end();
      }
      try {
        const hinted = await fetch(BASE + '/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: PHONE, purpose: 'login', code: code2, tenant_id: SECOND_TENANT })
        });
        const hintedJson = await hinted.json().catch(() => ({}));
        check('verify with tenant_id hint 201', hinted.status === 201, hinted.status);
        const hintedPayload = decodeJwt(hintedJson.access_token);
        check('hinted token scoped to the chosen tenant', hintedPayload?.tenant_id === SECOND_TENANT, hintedPayload);
        check('hinted user.tenant_id matches the hint', hintedJson.user?.tenant_id === SECOND_TENANT, hintedJson.user);
        const hintedMemberships = Array.isArray(hintedJson.user?.memberships) ? hintedJson.user.memberships : [];
        check('hint is ordered first in memberships[]', hintedMemberships[0]?.tenantId === SECOND_TENANT, hintedMemberships);
        check('both memberships are listed', hintedMemberships.length >= 2, hintedMemberships);
        const switchRef = await fetch(BASE + '/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: hintedJson.refresh_token, tenant_id: SECOND_TENANT })
        });
        const switchJson = await switchRef.json().catch(() => ({}));
        check('refresh with tenant_id hint keeps the chosen tenant',
          (switchRef.status === 200 || switchRef.status === 201) &&
          decodeJwt(switchJson.access_token)?.tenant_id === SECOND_TENANT, switchJson);
      } finally {
        const c = new Client({ connectionString: SUPER_URL });
        await c.connect();
        try {
          await c.query('DELETE FROM otp_challenges WHERE phone = $1', [PHONE_LOCAL]);
          await c.query('DELETE FROM role_assignments WHERE tenant_id = $1', [SECOND_TENANT]);
          await c.query('DELETE FROM tenants WHERE id = $1', [SECOND_TENANT]);
        } finally {
          await c.end();
        }
      }
    }

    // 7. DB-001 / adm-01: forced TOTP enrollment for platform admins.
    if (SUPER_URL) {
      const ADMIN_PHONE = process.env.PROD_ADMIN_PHONE ?? '+923000000099';
      const ADMIN_SECRET = 'JBSWY3DPEHPK3PXP';
      const totpCode = (stepOffset = 0): string => {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        const clean = ADMIN_SECRET.replace(/=+$/, '');
        let bits = 0;
        let value = 0;
        const bytes: number[] = [];
        for (const ch of clean.toUpperCase()) {
          const idx = alphabet.indexOf(ch);
          if (idx < 0) continue;
          value = (value << 5) | idx;
          bits += 5;
          if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
          }
        }
        const counter = Math.floor(Date.now() / 30000) + stepOffset;
        const buf = Buffer.alloc(8);
        buf.writeBigUInt64BE(BigInt(counter));
        const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
        const offset = hmac[hmac.length - 1] & 0x0f;
        const num = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
        return String(num % 1000000).padStart(6, '0');
      };
      const seedChallenge = async (): Promise<void> => {
        const c = new Client({ connectionString: SUPER_URL });
        await c.connect();
        try {
          await c.query(
            `INSERT INTO otp_challenges (phone, purpose, code_hash, expires_at, attempts, created_at)
             VALUES ($1, 'login', $2, now() + interval '5 minutes', 0, now())
             ON CONFLICT (phone, purpose) DO UPDATE
               SET code_hash = EXCLUDED.code_hash,
                   expires_at = EXCLUDED.expires_at,
                   attempts = 0,
                   created_at = now()`,
            [normalizePhone(ADMIN_PHONE), hashOtpCode(normalizePhone(ADMIN_PHONE), 'login', '654321')]
          );
        } finally {
          await c.end();
        }
      };
      const superDb = new Client({ connectionString: SUPER_URL });
      await superDb.connect();
      try {
        await superDb.query(
          "UPDATE users SET is_platform_admin = false, status = 'blocked' WHERE phone = $1 OR normalize_pk_phone(phone) = $1",
          [ADMIN_PHONE]
        );
        await superDb.query(
          `INSERT INTO users (id, phone, name, status, is_platform_admin, pending_totp_secret)
           VALUES (gen_random_uuid(), $1, 'ProdAuth Admin', 'active', true, $2)
           ON CONFLICT (phone) DO UPDATE
             SET is_platform_admin = true,
                 status = 'active'::user_status,
                 pending_totp_secret = CASE
                   WHEN users.totp_secret IS NULL AND users.pending_totp_secret IS NULL
                   THEN EXCLUDED.pending_totp_secret
                   ELSE users.pending_totp_secret
                 END,
                 totp_last_step = NULL`,
          [ADMIN_PHONE, ADMIN_SECRET]
        );
        await superDb.query('DELETE FROM otp_challenges WHERE phone = $1 OR normalize_pk_phone(phone) = $1', [ADMIN_PHONE]);

        await fetch(BASE + '/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: ADMIN_PHONE, purpose: 'login' })
        });

        // (c) pending secret + no TOTP code → 401 TOTP_REQUIRED (fresh challenge).
        await seedChallenge();
        let v = await fetch(BASE + '/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: ADMIN_PHONE, purpose: 'login', code: '654321' })
        });
        let vj = await v.json().catch(() => ({}));
        check('admin pending-enroll: verify without TOTP → 401 TOTP_REQUIRED', v.status === 401 && vj.code === 'TOTP_REQUIRED', [v.status, vj.code]);

        // (d) wrong TOTP → 401 TOTP_INVALID (fresh challenge).
        await seedChallenge();
        v = await fetch(BASE + '/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: ADMIN_PHONE, purpose: 'login', code: '654321', totp: '000000' })
        });
        vj = await v.json().catch(() => ({}));
        check('admin pending-enroll: wrong TOTP → 401 TOTP_INVALID', v.status === 401 && vj.code === 'TOTP_INVALID', [v.status, vj.code]);

        // (e) valid TOTP → 201 and enrollment confirmed (fresh challenge).
        await seedChallenge();
        const debugTotp = totpCode();
        if (process.env.PROD_AUTH_DEBUG === '1') {
          console.error(
            `  [DEBUG step-e] totp=${debugTotp} stepMs=${Date.now() % 30000} counter=${Math.floor(Date.now() / 30000)}`
          );
        }
        v = await fetch(BASE + '/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: ADMIN_PHONE, purpose: 'login', code: '654321', totp: debugTotp })
        });
        vj = await v.json().catch(() => ({}));
        if (v.status !== 200 && v.status !== 201) {
          console.error('  [DEBUG step-e] status=' + v.status + ' body=' + JSON.stringify(vj).slice(0, 400));
        }
        check(
          'admin first login with valid TOTP → 201 + platform admin claims',
          (v.status === 200 || v.status === 201) && vj.user?.is_platform_admin === true && vj.user?.role === 'admin',
          [v.status, vj]
        );

        // (f) the pending secret was confirmed into an active one.
        const rows = await superDb.query(
          `SELECT (totp_secret IS NOT NULL AND pending_totp_secret IS NULL) AS confirmed FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1`,
          [ADMIN_PHONE]
        );
        check('admin first login confirmed the pending TOTP enrollment', rows.rows[0]?.confirmed === true, rows.rows[0]);

        // (h) cleanup: demote and revoke this script's admin.
        await superDb.query(
          'UPDATE users SET is_platform_admin = false WHERE phone = $1 OR normalize_pk_phone(phone) = $1',
          [ADMIN_PHONE]
        );
        await superDb.query(
          `UPDATE refresh_sessions rs SET revoked_at = now()
            FROM users u WHERE u.phone = $1 AND rs.user_id = u.id AND rs.revoked_at IS NULL`,
          [ADMIN_PHONE]
        );
      } finally {
        await superDb.end();
      }
    } else {
      console.log('  · adm-01 enrollment section skipped (PG_SUPER_URL required)');
    }

    // 8. AUD-C4-008: re-enrollment against an ACTIVE factor must prove the
    // current code. Seeds totp_secret directly in Postgres (the real enrolled
    // state) so the DB-side conditional-update path is exercised — the
    // in-memory-only unit checks never touch it.
    if (SUPER_URL) {
      const ACTIVE_SECRET = 'JBSWY3DPEHPK3PXP';
      const REPLACED_PENDING = 'MFRGGZDFMZTWQ2LK';
      const dbx = new Client({ connectionString: SUPER_URL });
      await dbx.connect();
      try {
        await dbx.query(
          `UPDATE users
              SET totp_secret = $2, pending_totp_secret = NULL, totp_last_step = NULL
            WHERE phone = $1 OR normalize_pk_phone(phone) = $1`,
          [PHONE, ACTIVE_SECRET]
        );
        const authz = { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' };
        const readState = async (): Promise<{ active: string | null; pending: string | null } | undefined> => {
          const rows = await dbx.query(
            `SELECT totp_secret AS active, pending_totp_secret AS pending
               FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1`,
            [PHONE]
          );
          return rows.rows[0];
        };

        // (a) valid Bearer, no current_code -> 401 TOTP_REQUIRED.
        let r = await fetch(BASE + '/auth/2fa/enroll', {
          method: 'POST',
          headers: authz,
          body: JSON.stringify({})
        });
        let j = await r.json().catch(() => ({}));
        check(
          'AUD-C4-008: re-enroll with an active factor and no current_code → 401 TOTP_REQUIRED',
          r.status === 401 && j.code === 'TOTP_REQUIRED',
          [r.status, j.code]
        );

        // (b) wrong current_code -> 401 TOTP_INVALID.
        r = await fetch(BASE + '/auth/2fa/enroll', {
          method: 'POST',
          headers: authz,
          body: JSON.stringify({ current_code: '000000' })
        });
        j = await r.json().catch(() => ({}));
        check(
          'AUD-C4-008: re-enroll with a wrong current_code → 401 TOTP_INVALID',
          r.status === 401 && j.code === 'TOTP_INVALID',
          [r.status, j.code]
        );

        // (c) correct current_code -> success, a fresh PENDING secret staged,
        // and the active secret left untouched.
        r = await fetch(BASE + '/auth/2fa/enroll', {
          method: 'POST',
          headers: authz,
          body: JSON.stringify({ current_code: totpCodeFor(ACTIVE_SECRET) })
        });
        j = await r.json().catch(() => ({}));
        const stagedSecret = typeof j.secret === 'string' ? (j.secret as string) : '';
        check(
          'AUD-C4-008: re-enroll with the correct current_code stages a pending secret',
          (r.status === 200 || r.status === 201) && stagedSecret.length > 0,
          [r.status, Object.keys(j)]
        );
        let state = await readState();
        check(
          'AUD-C4-008: active secret unchanged and pending equals the returned secret',
          state?.active === ACTIVE_SECRET && state?.pending === stagedSecret,
          state
        );

        // (c2) valid PENDING code + wrong current_code -> 401 TOTP_INVALID,
        // and nothing is promoted.
        r = await fetch(BASE + '/auth/2fa/verify', {
          method: 'POST',
          headers: authz,
          body: JSON.stringify({ code: totpCodeFor(stagedSecret), current_code: '000000' })
        });
        j = await r.json().catch(() => ({}));
        check(
          'AUD-C4-008: verify a valid pending code with a wrong current_code → 401 TOTP_INVALID',
          r.status === 401 && j.code === 'TOTP_INVALID',
          [r.status, j.code]
        );
        state = await readState();
        check(
          'AUD-C4-008: the failed verify promoted nothing',
          state?.active === ACTIVE_SECRET && state?.pending === stagedSecret,
          state
        );

        // (d) a concurrent re-enroll between verify and confirm leaves a
        // DIFFERENT pending secret in the row; the verified (now stale) secret
        // must not be promoted by the conditional UPDATE.
        const { AuthService } = await import('../src/modules/auth/auth.service');
        const authSvc = app.get(AuthService);
        await dbx.query(
          `UPDATE users SET pending_totp_secret = $2
            WHERE phone = $1 OR normalize_pk_phone(phone) = $1`,
          [PHONE, REPLACED_PENDING]
        );
        await authSvc.confirmTotpSecret(PHONE, stagedSecret);
        state = await readState();
        check(
          'AUD-C4-008: a stale pending secret is not promoted after a concurrent re-enroll',
          state?.active === ACTIVE_SECRET && state?.pending === REPLACED_PENDING,
          state
        );
      } finally {
        // Restore the shared seed user to "no 2FA" so later runs log in cleanly.
        await dbx
          .query(
            `UPDATE users
                SET totp_secret = NULL, pending_totp_secret = NULL, totp_last_step = NULL
              WHERE phone = $1 OR normalize_pk_phone(phone) = $1`,
            [PHONE]
          )
          .catch(() => undefined);
        await dbx
          .query(
            `UPDATE refresh_sessions rs SET revoked_at = now()
              FROM users u
             WHERE u.phone = $1 AND rs.user_id = u.id AND rs.revoked_at IS NULL`,
            [PHONE]
          )
          .catch(() => undefined);
        await dbx.end();
      }
    } else {
      console.log('  · AUD-C4-008 re-enroll section skipped (PG_SUPER_URL required)');
    }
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
