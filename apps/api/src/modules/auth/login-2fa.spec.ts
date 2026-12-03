// SYS5-API-001/002/003/006 + SYS5-SEC-001/002 regression specs for the
// login-2FA flow and the dev-auth middleware kill-switch.
//
// Wiring: scripts/unit.spec.ts must import and register this file
// (import { runAuth2faSpecs } from '../src/modules/auth/login-2fa.spec';
//  await runAuth2faSpecs(check);) — the runner file belongs to another
// workstream, so this spec stays self-contained until it is wired.
import * as assert from 'node:assert/strict';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { Login2faChallengeRepository } from './login-2fa-challenge.repository';
import { TenantMiddleware } from '../../common/tenant/tenant.middleware';
import { getTenantContext } from '../../common/tenant/tenant-context';

/** Structural twin of scripts/lib/check.ts's UnitCheck so this spec needs no
 *  cross-directory import (scripts/ is excluded from the src tsconfig). */
export type UnitCheck = (name: string, fn: () => void | Promise<void>) => Promise<void>;

function passwordHash(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return 'scryptv1:' + salt + ':' + scryptSync(password, 'cm_pin_v2:' + salt, 32).toString('hex');
}

function expectErrorCode(err: unknown): string {
  return (err as { response?: { code?: string } })?.response?.code ?? '';
}

/** A fake DataSource whose query() serves users, membership and the login_2fa
 *  challenge table from closures. `onInsertChallenge` receives the persisted
 *  row (hash only — never the raw code). */
function fakeDataSource(opts: {
  user?: Record<string, unknown> | null;
  membership?: { tenant_id: string; role: string } | null;
  onInsertChallenge?: (challengeId: string, codeHash: string) => void;
  challenges?: Map<string, { codeHash: string; salt: string; userId: string; phone: string; tenantId: string; role: string; attempts: number; expiresAt: number }>;
}) {
  const challenges = opts.challenges ?? new Map<string, { codeHash: string; salt: string; userId: string; phone: string; tenantId: string; role: string; attempts: number; expiresAt: number }>();
  return {
    isInitialized: true,
    query: async (sql: string, params?: unknown[]) => {
      if (/INSERT INTO login_2fa_challenges/i.test(sql)) {
        const row = {
          codeHash: String(params?.[1]),
          salt: String(params?.[2]),
          userId: String(params?.[3]),
          phone: String(params?.[4]),
          tenantId: String(params?.[5]),
          role: String(params?.[6]),
          attempts: Number(params?.[7]),
          expiresAt: Number(params?.[8])
        };
        challenges.set(String(params?.[0]), row);
        opts.onInsertChallenge?.(String(params?.[0]), row.codeHash);
        return [];
      }
      if (/DELETE FROM login_2fa_challenges/i.test(sql)) {
        challenges.delete(String(params?.[0]));
        return [];
      }
      if (/UPDATE login_2fa_challenges/i.test(sql)) {
        const row = challenges.get(String(params?.[0]));
        if (row) row.attempts += 1;
        return [];
      }
      if (/FROM login_2fa_challenges/i.test(sql)) {
        const row = challenges.get(String(params?.[0]));
        return row
          ? [{
              challenge_id: params?.[0],
              code_hash: row.codeHash,
              salt: row.salt,
              user_id: row.userId,
              phone: row.phone,
              tenant_id: row.tenantId,
              role: row.role,
              attempts: row.attempts,
              expires_at: new Date(row.expiresAt)
            }]
          : [];
      }
      if (/FROM users/i.test(sql)) return opts.user ? [opts.user] : [];
      if (sql.includes('platform_user_primary_membership')) return opts.membership ? [opts.membership] : [];
      return [];
    },
    challenges
  } as never;
}

const OWNER_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  phone: '03001110001',
  email: 'owner@lawn.pk',
  password_hash: ''
};
const OWNER_MEMBERSHIP = { tenant_id: '22222222-2222-4222-8222-222222222222', role: 'owner' };

export async function runAuth2faSpecs(check: UnitCheck): Promise<void> {
  await check('SYS5-API-001: an unknown EMAIL identifier returns 401 (never 503) and never inserts a user row', async () => {
    const queries: string[] = [];
    const ds = fakeDataSource({
      user: null,
      membership: null
    });
    const recordingDs = {
      isInitialized: true,
      query: async (sql: string, params?: unknown[]) => {
        queries.push(sql);
        return (ds as { query: (s: string, p?: unknown[]) => Promise<unknown> }).query(sql, params);
      }
    } as never;
    const svc = new AuthService(recordingDs);
    await assert.rejects(
      () => svc.requestLogin2fa('nobody@example.com', 'WrongPass@123'),
      (e: unknown) => e instanceof HttpException && e.getStatus() === 401 && expectErrorCode(e) === 'INVALID_CREDENTIALS'
    );
    assert.ok(!queries.some((q) => /INSERT\s+INTO\s+users/i.test(q)), 'no user row may be provisioned for an unknown email');
  });

  await check('SYS5-API-001: an unknown PHONE identifier returns 401 and never inserts a user row', async () => {
    const queries: string[] = [];
    const ds = fakeDataSource({ user: null, membership: null });
    const recordingDs = {
      isInitialized: true,
      query: async (sql: string, params?: unknown[]) => {
        queries.push(sql);
        return (ds as { query: (s: string, p?: unknown[]) => Promise<unknown> }).query(sql, params);
      }
    } as never;
    const svc = new AuthService(recordingDs);
    await assert.rejects(
      () => svc.requestLogin2fa('03009990009', 'WrongPass@123'),
      (e: unknown) => e instanceof HttpException && e.getStatus() === 401 && expectErrorCode(e) === 'INVALID_CREDENTIALS'
    );
    assert.ok(!queries.some((q) => /INSERT\s+INTO\s+users/i.test(q)), 'no user row may be provisioned for an unknown phone');
  });

  await check('SYS5-API-001: a KNOWN email identifier with a correct password issues a 2FA challenge (and never inserts)', async () => {
    const pwHash = passwordHash('Lawn@12345');
    const queries: string[] = [];
    const ds = fakeDataSource({ user: { ...OWNER_USER, password_hash: pwHash }, membership: OWNER_MEMBERSHIP });
    const recordingDs = {
      isInitialized: true,
      query: async (sql: string, params?: unknown[]) => {
        queries.push(sql);
        return (ds as { query: (s: string, p?: unknown[]) => Promise<unknown> }).query(sql, params);
      }
    } as never;
    const svc = new AuthService(recordingDs);
    const req = await svc.requestLogin2fa('owner@lawn.pk', 'Lawn@12345');
    assert.ok(req.challengeId);
    assert.equal(req.emailMasked, 'o***@lawn.pk');
    assert.ok(!queries.some((q) => /INSERT\s+INTO\s+users/i.test(q)), 'the email lookup never auto-provisions');
  });

  await check('SYS5-API-002: the challenge repository persists a salted-hash round-trip (issue, attempt, consume)', async () => {
    const challenges = new Map<string, { codeHash: string; salt: string; userId: string; phone: string; tenantId: string; role: string; attempts: number; expiresAt: number }>();
    const ds = fakeDataSource({ challenges });
    const repo = new Login2faChallengeRepository(ds);
    const salt = randomBytes(16).toString('hex');
    const codeHash = createHash('sha256').update('cm_login2fa_v1:' + salt + ':123456').digest('hex');
    const expiresAt = Date.now() + 600_000;
    await repo.save({
      challengeId: 'c1', codeHash, salt, userId: 'u1', phone: '03001110001',
      tenantId: 't1', role: 'owner', attempts: 0, expiresAt
    });
    const found = await repo.find('c1');
    assert.ok(found, 'the persisted challenge is readable');
    assert.equal(found!.codeHash, codeHash);
    assert.equal(found!.attempts, 0);
    assert.ok(Math.abs(found!.expiresAt - expiresAt) < 1000, 'expiry round-trips');
    assert.ok(!challenges.get('c1')!.codeHash.includes('123456'), 'the persisted state never contains the raw code');
    await repo.incrementAttempts('c1');
    assert.equal((await repo.find('c1'))!.attempts, 1, 'failed attempts persist');
    await repo.delete('c1');
    assert.equal(await repo.find('c1'), null, 'a consumed challenge is gone');
    assert.equal(await repo.find('unknown'), null);
  });

  await check('SYS5-API-002/003: AuthService verifies against the persisted row and sends the code only via a transient notification', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    try {
      const pwHash = passwordHash('Lawn@12345');
      let persistedCodeHash: string | undefined;
      const ds = fakeDataSource({
        user: { ...OWNER_USER, password_hash: pwHash },
        membership: OWNER_MEMBERSHIP,
        onInsertChallenge: (_id, codeHash) => { persistedCodeHash = codeHash; }
      });
      let capturedNotify: { transient?: boolean; payload?: Record<string, unknown> } | undefined;
      const notifications = {
        send: async (input: { transient?: boolean; payload?: Record<string, unknown> }) => {
          capturedNotify = input;
          return { status: 'sent' as const };
        }
      } as never;
      const svc = new AuthService(ds, notifications);
      const req = await svc.requestLogin2fa('03001110001', 'Lawn@12345');
      assert.equal(capturedNotify?.transient, true, 'the 2FA email is a transient dispatch');
      const rawCode = String(capturedNotify?.payload?.code ?? '');
      assert.match(rawCode, /^\d{6}$/, 'the raw code exists only in the transient dispatch payload');
      assert.ok(persistedCodeHash, 'the challenge row is persisted');
      assert.match(persistedCodeHash!, /^[0-9a-f]{64}$/);
      assert.ok(!persistedCodeHash!.includes(rawCode), 'notifications/challenge persistence never stores the raw code');

      // Wrong code charges the PERSISTED attempt counter.
      await assert.rejects(
        () => svc.verifyLogin2fa(req.challengeId, '000000', true),
        (e: unknown) => expectErrorCode(e) === 'LOGIN_CODE_INVALID'
      );
      assert.equal((await new Login2faChallengeRepository(ds).find(req.challengeId))!.attempts, 1);

      // The correct code verifies once and consumes the persisted row.
      assert.ok(req.devCode && /^\d{6}$/.test(req.devCode), 'devCode double gate (development + DEV_AUTH_ENABLED)');
      const ok = await svc.verifyLogin2fa(req.challengeId, req.devCode!, true);
      assert.equal(ok.user.role, 'owner');
      // SYS5-XSYS-007: tenant_id must be snake_case and always set on success.
      assert.equal(ok.user.tenant_id, OWNER_MEMBERSHIP.tenant_id);
      assert.ok(ok.refreshToken.length > 20);
      assert.equal(await new Login2faChallengeRepository(ds).find(req.challengeId), null, 'consume deletes the persisted row');

      // Replay is dead.
      await assert.rejects(
        () => svc.verifyLogin2fa(req.challengeId, req.devCode!, true),
        (e: unknown) => expectErrorCode(e) === 'LOGIN_CHALLENGE_EXPIRED'
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  await check('SYS5-API-006: devCode is double-gated — development AND DEV_AUTH_ENABLED=true', async () => {
    const pwHash = passwordHash('Lawn@12345');
    const ds = fakeDataSource({ user: { ...OWNER_USER, password_hash: pwHash }, membership: OWNER_MEMBERSHIP });
    const svc = new AuthService(ds);
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.equal((await svc.requestLogin2fa('03001110001', 'Lawn@12345')).devCode, undefined, 'never in production');
      process.env.NODE_ENV = 'test';
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.equal((await svc.requestLogin2fa('03001110001', 'Lawn@12345')).devCode, undefined, 'never in test');
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'false';
      assert.equal((await svc.requestLogin2fa('03001110001', 'Lawn@12345')).devCode, undefined, 'never without the DEV_AUTH flag');
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.match(String((await svc.requestLogin2fa('03001110001', 'Lawn@12345')).devCode ?? ''), /^\d{6}$/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  await check('SYS5-SEC-001/002: DEV_AUTH_HARD_OFF makes dev-auth inert; admin impersonation needs a non-empty matching token that is never logged', async () => {
    const prev: Record<string, string | undefined> = {
      NODE_ENV: process.env.NODE_ENV,
      DEV_AUTH_ENABLED: process.env.DEV_AUTH_ENABLED,
      DEV_AUTH_HARD_OFF: process.env.DEV_AUTH_HARD_OFF,
      DEV_ADMIN_TOKEN: process.env.DEV_ADMIN_TOKEN
    };
    const restore = () => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    const jwt = { verify: () => ({}) };
    const run = (mw: TenantMiddleware, headers: Record<string, string>): Promise<ReturnType<typeof getTenantContext>> =>
      new Promise((resolve) => {
        const req = { originalUrl: '/api/v1/admin/shops', url: '/api/v1/admin/shops', method: 'GET', headers, res: {} };
        mw.use(req, req.res, () => resolve(getTenantContext()));
      });
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (msg?: unknown, ...rest: unknown[]) => {
      warnings.push(String(msg));
    };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';
      process.env.DEV_ADMIN_TOKEN = 'ci-dev-admin-token';

      // HARD kill-switch: even armed, DEV_AUTH_HARD_OFF=true makes the path inert.
      process.env.DEV_AUTH_HARD_OFF = 'true';
      const hardOffMw = new TenantMiddleware(jwt as never, undefined);
      const hardOffCtx = await run(hardOffMw, {
        'x-dev-user-id': 'admin-e2e',
        'x-dev-admin-token': 'ci-dev-admin-token',
        'x-dev-tenant-id': 't1'
      });
      assert.equal(hardOffCtx?.role, 'customer', 'hard-off falls back to the unauthenticated context');
      assert.equal(hardOffCtx?.tenantId, '');

      // Empty DEV_ADMIN_TOKEN counts as unset — the admin branch must reject.
      delete process.env.DEV_AUTH_HARD_OFF;
      process.env.DEV_ADMIN_TOKEN = '';
      const emptyTokenMw = new TenantMiddleware(jwt as never, undefined);
      const emptyTokenCtx = await run(emptyTokenMw, { 'x-dev-user-id': 'admin-e2e', 'x-dev-admin-token': '' });
      assert.equal(emptyTokenCtx?.role, 'customer', 'an empty DEV_ADMIN_TOKEN never grants admin');

      // Matching token grants admin, and no warning/log line ever contains the token.
      process.env.DEV_ADMIN_TOKEN = 'ci-dev-admin-token';
      const okMw = new TenantMiddleware(jwt as never, undefined);
      const okCtx = await run(okMw, { 'x-dev-user-id': 'admin-e2e', 'x-dev-admin-token': 'ci-dev-admin-token' });
      assert.equal(okCtx?.role, 'admin', 'a matching token grants the admin identity');
      for (const w of warnings) {
        assert.ok(!w.includes('ci-dev-admin-token'), 'the DEV_ADMIN_TOKEN value must never appear in any warning');
      }
    } finally {
      console.warn = origWarn;
      restore();
    }
  });
}
