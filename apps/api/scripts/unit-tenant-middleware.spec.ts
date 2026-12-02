// SYS3-TST-003: coverage for the tenant middleware's authorization branches —
// every bearer-token lane (platform admin, tenant, customer, API key, scoped
// support sessions, TOTP-enroll) and the dev-auth lane, so the isolation
// layer's critical paths cannot silently drop to zero.
import * as assert from 'node:assert/strict';
import { TenantMiddleware } from '../src/common/tenant/tenant.middleware';
import { getTenantContext } from '../src/common/tenant/tenant-context';
import { UnitCheck } from './lib/check';

type P = Record<string, unknown>;

function middleware(jwtPayloads: { verify: () => P }, env: Record<string, string> = {}) {
  const prev = { ...process.env };
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  const mw = new TenantMiddleware(jwtPayloads as never, undefined);
  const restore = () => {
    for (const k of Object.keys(env)) delete process.env[k];
    Object.assign(process.env, prev);
  };
  return { mw, restore };
}

function req(path: string, method: string, headers: Record<string, string> = {}) {
  return { originalUrl: path, url: path, method, headers, res: { locals: {} } };
}

function runOnce(mw: TenantMiddleware, r: ReturnType<typeof req>): Promise<void> | { threw: unknown } {
  return new Promise<void>((resolve) => {
    let threw: unknown = null;
    try {
      mw.use(r, r.res, () => resolve());
    } catch (e) {
      threw = e;
      resolve();
    }
  });
}

export async function runTenantMiddlewareSpecs(check: UnitCheck): Promise<void> {
  await check('tenant middleware: TOTP-enroll tokens are rejected outside /auth/2fa', async () => {
    const { mw, restore } = middleware({ verify: () => ({ typ: 'totp_enroll', scope: 'totp_enroll', sub: 'u1' }) });
    try {
      const r = req('/api/v1/pos/carts', 'GET', { authorization: 'Bearer t' });
      let threw: unknown;
      try { mw.use(r, r.res, () => undefined); } catch (e) { threw = e; }
      assert.ok(threw instanceof Error && (threw as Error).message.includes('TOTP enrollment'), String(threw));
    } finally { restore(); }
  });

  await check('tenant middleware: platform-admin lane requires is_platform_admin AND /admin path', async () => {
    const { mw, restore } = middleware({ verify: () => ({ is_platform_admin: true, sub: 'admin-1' }) });
    try {
      const r = req('/api/v1/admin/shops', 'GET', { authorization: 'Bearer t' });
      let captured: ReturnType<typeof getTenantContext>;
      mw.use(r, r.res, () => { captured = getTenantContext(); });
      assert.equal(captured?.role, 'admin');
      assert.equal(captured?.scoped, false);
      // A bare role='admin' claim (tenant-level) must NOT enter the platform lane.
      const { mw: mw2, restore: restore2 } = middleware({ verify: () => ({ role: 'admin', tenant_id: '11111111-1111-4111-8111-111111111111', sub: 'u1' }) });
      try {
        const r2 = req('/api/v1/admin/shops', 'GET', { authorization: 'Bearer t' });
        let captured2: ReturnType<typeof getTenantContext>;
        mw2.use(r2, r2.res, () => { captured2 = getTenantContext(); });
        assert.equal(captured2?.role, 'admin', 'the tenant-level admin role is preserved');
        assert.equal(captured2?.tenantId, '11111111-1111-4111-8111-111111111111', 'and stays tenant-scoped (not the platform lane)');
        assert.equal(captured2?.userId, 'u1');
      } finally { restore2(); }
    } finally { restore(); }
  });

  await check('tenant middleware: customer tokens are storefront-only; API keys are /pub-only; scoped sessions are read-only', async () => {
    const cases: Array<{ payload: P; path: string; method: string; err: RegExp }> = [
      { payload: { tenant_id: '11111111-1111-4111-8111-111111111111', sub: 'c1', role: 'customer', customer: true }, path: '/api/v1/pos/carts', method: 'POST', err: /Customer tokens/ },
      { payload: { tenant_id: '11111111-1111-4111-8111-111111111111', sub: 'k1', role: 'api' }, path: '/api/v1/orders', method: 'GET', err: /API keys/ },
      { payload: { tenant_id: '11111111-1111-4111-8111-111111111111', sub: 's1', role: 'staff', scoped: true, reason: 'support' }, path: '/api/v1/orders', method: 'POST', err: /Support sessions/ },
    ];
    for (const c of cases) {
      const { mw, restore } = middleware({ verify: () => c.payload });
      try {
        const r = req(c.path, c.method, { authorization: 'Bearer t' });
        let threw: unknown;
        try { mw.use(r, r.res, () => undefined); } catch (e) { threw = e; }
        // Nest HttpException bodies can be objects — stringify for the match.
        const msg = typeof (threw as { message?: unknown })?.message === 'string'
          ? (threw as { message: string }).message
          : JSON.stringify((threw as { message?: unknown })?.message ?? threw);
        assert.ok(threw instanceof Error && c.err.test(msg), String(threw));
      } finally { restore(); }
    }
  });

  await check('tenant middleware: dev-auth headers resolve a tenant context in development', async () => {
    const { mw, restore } = middleware({ verify: () => ({}) }, { NODE_ENV: 'development', DEV_AUTH_ENABLED: 'true' });
    try {
      const r = req('/api/v1/pos/carts', 'GET', { 'x-dev-tenant-id': '11111111-1111-4111-8111-111111111111', 'x-dev-user-id': 'e2e-owner' });
      let captured: ReturnType<typeof getTenantContext>;
      mw.use(r, r.res, () => { captured = getTenantContext(); });
      assert.equal(captured?.tenantId, '11111111-1111-4111-8111-111111111111');
      assert.equal(captured?.role, 'owner');
    } finally { restore(); }
  });

  await check('tenant middleware: no credentials in production fall back to the unauthenticated context', async () => {
    const { mw, restore } = middleware({ verify: () => ({}) }, { NODE_ENV: 'production', DEV_AUTH_ENABLED: '' });
    try {
      const r = req('/api/v1/pos/carts', 'GET');
      let captured: ReturnType<typeof getTenantContext>;
      let nextCalled = false;
      mw.use(r, r.res, () => { nextCalled = true; captured = getTenantContext(); });
      assert.ok(nextCalled);
      assert.equal(captured?.role, 'customer');
      assert.equal(captured?.tenantId, '');
    } finally { restore(); }
  });
}
