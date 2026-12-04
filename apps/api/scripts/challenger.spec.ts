import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { lookup } from 'node:dns/promises';
import { JwtService } from '@nestjs/jwt';
import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import '../src/load-env'; // .env side effect previously inherited via app.module (qa-02)
import { validateRuntimeEnv } from '../src/runtime-env';
import { recordFailure } from './lib/failure-dump';
import { isPrivateOrReservedAddr, WebhooksService } from '../src/modules/integrations/webhooks.service';
import { TenantMiddleware } from '../src/common/tenant/tenant.middleware';
import { OwnerGuard } from '../src/common/tenant/owner.guard';
import { getTenantContext, requireTenant, runWithTenant, TenantContext } from '../src/common/tenant/tenant-context';
import { OtpService } from '../src/modules/auth/otp.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { PinService } from '../src/modules/auth/pin.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateProductDto, PresignedMediaUrlDto } from '../src/modules/catalog/dto/catalog.dto';
import { BulkReportsDto, ModerateReportDto, RemedyReportDto, ResolveReportDto } from '../src/modules/admin/admin.controller';
import { CatalogService } from '../src/modules/catalog/catalog.service';
import { CatalogRepository } from '../src/modules/catalog/catalog.repository';
import { RateLimitMiddleware } from '../src/common/http/rate-limit.middleware';
import { ShippingService } from '../src/modules/shipping/shipping.service';

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log('  [PASS] ' + name);
  } catch (err: any) {
    const errorMsg = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ name, passed: false, error: errorMsg });
    console.error('  [FAIL] ' + name + '\n         ' + (err?.message || err));
    // AUD-C2-034: persist the failure for the CI artifact.
    recordFailure('challenger', name, errorMsg.slice(0, 1000));
  }
}

async function runChallengerVerification() {
  console.log('================================================================');
  console.log('EMPIRICAL CHALLENGER SECURITY SUITE — ADVERSARIAL STRESS HARNESS');
  console.log('================================================================\n');

  // =========================================================================
  // CONTROL 1: DEV AUTH LOCK & DEV HEADERS
  // =========================================================================
  console.log('--- Control 1: Dev Auth Lock (X-Dev-Tenant-Id, X-Dev-User-Id, dev OTP, dev PIN) ---');

  const jwt = new JwtService({ secret: 'test-secret-at-least-32-chars-long-for-jwt!' });
  const middleware = new TenantMiddleware(jwt, undefined);

  // 1.1 Development mode + DEV_AUTH_ENABLED='true' accepts dev headers
  await test('1.1 Dev Auth: Accepted when NODE_ENV=development AND DEV_AUTH_ENABLED=true', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678',
          'x-dev-role': 'owner'
        }
      };
      const res = {};
      middleware.use(req, res, () => {
        capturedCtx = getTenantContext();
      });

      assert.ok(capturedCtx, 'Context must be populated in dev mode with dev auth enabled');
      assert.equal(capturedCtx.tenantId, 'tenant-uuid-1234');
      assert.equal(capturedCtx.userId, 'user-uuid-5678');
      assert.equal(capturedCtx.role, 'owner');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.2 Production mode + DEV_AUTH_ENABLED='true' MUST IGNORE dev headers
  await test('1.2 Dev Auth: Ignored when NODE_ENV=production even if DEV_AUTH_ENABLED=true', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678',
          'x-dev-role': 'owner'
        }
      };
      const res = {};
      middleware.use(req, res, () => {
        capturedCtx = getTenantContext();
      });

      assert.ok(capturedCtx, 'Context exists (fallback)');
      assert.equal(capturedCtx.tenantId, '', 'Tenant ID must be empty (dev header ignored)');
      assert.equal(capturedCtx.userId, '', 'User ID must be empty (dev header ignored)');
      assert.equal(capturedCtx.role, 'customer', 'Role must fallback to customer');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.3 Production mode + DEV_AUTH_ENABLED='false' MUST IGNORE dev headers
  await test('1.3 Dev Auth: Ignored when NODE_ENV=production AND DEV_AUTH_ENABLED=false', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'false';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.tenantId, '');
      assert.equal(capturedCtx?.userId, '');
      assert.equal(capturedCtx?.role, 'customer');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.4 Staging mode + DEV_AUTH_ENABLED='true' MUST IGNORE dev headers
  await test('1.4 Dev Auth: Ignored when NODE_ENV=staging AND DEV_AUTH_ENABLED=true', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'staging';
      process.env.DEV_AUTH_ENABLED = 'true';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.tenantId, '');
      assert.equal(capturedCtx?.userId, '');
      assert.equal(capturedCtx?.role, 'customer');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.5 Development mode + DEV_AUTH_ENABLED='false' MUST IGNORE dev headers
  await test('1.5 Dev Auth: Ignored when NODE_ENV=development BUT DEV_AUTH_ENABLED=false', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'false';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.tenantId, '');
      assert.equal(capturedCtx?.userId, '');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.6 Development mode + DEV_AUTH_ENABLED undefined MUST IGNORE dev headers
  await test('1.6 Dev Auth: Ignored when NODE_ENV=development BUT DEV_AUTH_ENABLED is undefined', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      delete process.env.DEV_AUTH_ENABLED;

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.tenantId, '');
      assert.equal(capturedCtx?.userId, '');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.7 Admin role spoofing via x-dev-user-id='admin-attacker' in production fails
  await test('1.7 Dev Auth Spoof: Admin elevation via x-dev-user-id fails in production', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/admin/tenants',
        headers: {
          'x-dev-user-id': 'admin-attacker'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.notEqual(capturedCtx?.role, 'admin');
      assert.equal(capturedCtx?.role, 'customer');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.11 SEC-001: admin impersonation rejected when DEV_ADMIN_TOKEN is unset
  await test('1.11 Dev Auth Admin: rejected when DEV_ADMIN_TOKEN is unset', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';
      delete process.env.DEV_ADMIN_TOKEN;

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/admin/tenants',
        headers: { 'x-dev-user-id': 'admin-attacker' }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.tenantId, '');
      assert.equal(capturedCtx?.userId, '');
      assert.equal(capturedCtx?.role, 'customer');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.12 SEC-001: admin impersonation accepted only with matching token
  await test('1.12 Dev Auth Admin: accepted when DEV_ADMIN_TOKEN matches', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';
      process.env.DEV_ADMIN_TOKEN = 'dev-admin-token-123';

      let capturedCtx: TenantContext | undefined;
      const req = {
        originalUrl: '/api/v1/admin/tenants',
        headers: {
          'x-dev-user-id': 'admin-dev',
          'x-dev-admin-token': 'dev-admin-token-123'
        }
      };
      middleware.use(req, {}, () => {
        capturedCtx = getTenantContext();
      });

      assert.equal(capturedCtx?.role, 'admin');
      assert.equal(capturedCtx?.userId, 'admin-dev');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.13 SEC-001: rejected on wrong or missing X-Dev-Admin-Token
  await test('1.13 Dev Auth Admin: rejected on wrong or missing X-Dev-Admin-Token', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';
      process.env.DEV_ADMIN_TOKEN = 'dev-admin-token-123';

      for (const headers of [
        { 'x-dev-user-id': 'admin-dev', 'x-dev-admin-token': 'wrong' },
        { 'x-dev-user-id': 'admin-dev' }
      ]) {
        let capturedCtx: TenantContext | undefined;
        const req = { originalUrl: '/api/v1/admin/tenants', headers };
        middleware.use(req, {}, () => {
          capturedCtx = getTenantContext();
        });
        assert.notEqual(capturedCtx?.role, 'admin');
        assert.equal(capturedCtx?.role, 'customer');
      }
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.8 Downstream protection: requireTenant() rejects requests when dev auth is locked out
  await test('1.8 Dev Auth Downstream: requireTenant() throws TENANT_SCOPE_VIOLATION in production', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'false';

      const req = {
        originalUrl: '/api/v1/pos/carts',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678'
        }
      };
      middleware.use(req, {}, () => {
        assert.throws(() => requireTenant(), (err: any) => {
          return err instanceof HttpException && err.getStatus() === 403;
        });
      });
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.9 Downstream protection: OwnerGuard rejects requests when dev auth is locked out
  await test('1.9 Dev Auth Downstream: OwnerGuard rejects spoofed owner when dev auth locked', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';

      const guard = new OwnerGuard();
      const mockExecutionContext: any = {
        switchToHttp: () => ({
          getRequest: () => ({ method: 'POST' })
        })
      };

      const req = {
        originalUrl: '/api/v1/catalog/products',
        headers: {
          'x-dev-tenant-id': 'tenant-uuid-1234',
          'x-dev-user-id': 'user-uuid-5678',
          'x-dev-role': 'owner'
        }
      };
      middleware.use(req, {}, () => {
        assert.throws(() => guard.canActivate(mockExecutionContext), (err: any) => {
          return err instanceof HttpException && err.getStatus() === 403;
        });
      });
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.10 OtpService: devCode strictly omitted in production/staging/dev-auth-disabled
  await test('1.10 Dev Auth OTP: OtpService does not leak devCode in production or when dev auth disabled', async () => {
    const prevEnv = { ...process.env };
    try {
      // SEC-011: env-independent resolving stub — this test mutates NODE_ENV
      // at runtime and must not depend on the SMS gateway console fallback.
      const otp = new OtpService({ send: async () => {} });

      // Production with dev auth true -> must NOT leak devCode
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';
      let res = await otp.request('03001234567', 'login');
      assert.equal(res.devCode, undefined, 'devCode must be undefined in production');

      // Development with dev auth false -> must NOT leak devCode
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'false';
      res = await otp.request('03001234568', 'login');
      assert.equal(res.devCode, undefined, 'devCode must be undefined when DEV_AUTH_ENABLED=false');

      // Development with dev auth true -> devCode present
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'true';
      res = await otp.request('03001234569', 'login');
      assert.ok(typeof res.devCode === 'string', 'devCode should be present in development with dev auth');
    } finally {
      process.env = prevEnv;
    }
  });

  // 1.10b SEC-011: OtpService fails loud when the SMS gateway cannot deliver
  await test('2.1 OTP fail-loud: request rejects 502 SMS_SEND_FAILED when the gateway fails and the challenge is not left verifiable', async () => {
    const otp = new OtpService({
      send: async () => {
        throw new Error('SMS gateway HTTP 502');
      }
    });
    await assert.rejects(
      () => otp.request('03001234599', 'login'),
      (err: any) =>
        err instanceof HttpException &&
        err.getStatus() === 502 &&
        (err.getResponse() as any).code === 'SMS_SEND_FAILED'
    );
    // The rolled-back challenge must not be verifiable with any code.
    assert.equal(await otp.peekVerify('03001234599', 'login', '000000'), false);
  });

  // 1.11 PinService: DEV_ELEVATION_PIN rejected in production or when dev auth disabled
  await test('1.11 Dev Auth PIN: PinService rejects DEV_ELEVATION_PIN outside development', async () => {
    const prevEnv = { ...process.env };
    try {
      const otp = new OtpService({ send: async () => {} });
      const auth = new AuthService();
      const pin = new PinService(otp, jwt, auth);

      process.env.DEV_ELEVATION_PIN = '9999';

      // Production with dev auth true -> DEV_ELEVATION_PIN must be rejected
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'true';
      await assert.rejects(
        () => pin.verify('03001234567', '9999', 'pos_sensitive'),
        (err: any) => err instanceof HttpException && err.getStatus() === 401
      );

      // Development with dev auth false -> DEV_ELEVATION_PIN must be rejected
      process.env.NODE_ENV = 'development';
      process.env.DEV_AUTH_ENABLED = 'false';
      await assert.rejects(
        () => pin.verify('03001234567', '9999', 'pos_sensitive'),
        (err: any) => err instanceof HttpException && err.getStatus() === 401
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // =========================================================================
  // CONTROL 2: JWT SECRET & RUNTIME ENV VALIDATION
  // =========================================================================
  console.log('\n--- Control 2: JWT Secret Validation (validateRuntimeEnv) ---');

  const nonDevModes = ['production', 'staging', 'prod', 'uat', 'custom_env', undefined];

  for (const mode of nonDevModes) {
    const label = mode === undefined ? 'undefined (default to production)' : mode;

    await test(`2.1 JWT Secret: Rejects empty or missing secret in mode: ${label}`, () => {
      const prevEnv = { ...process.env };
      try {
        if (mode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = mode;

        delete process.env.JWT_SECRET;
        process.env.DEV_AUTH_ENABLED = 'false';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

        process.env.JWT_SECRET = '';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);
      } finally {
        process.env = prevEnv;
      }
    });

    await test(`2.2 JWT Secret: Rejects short secrets (<32 chars) in mode: ${label}`, () => {
      const prevEnv = { ...process.env };
      try {
        if (mode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = mode;

        process.env.DEV_AUTH_ENABLED = 'false';

        // 1 char
        process.env.JWT_SECRET = 'x';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

        // 16 chars
        process.env.JWT_SECRET = '1234567890123456';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

        // 31 chars boundary check (off-by-one stress)
        process.env.JWT_SECRET = 'a'.repeat(31);
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

        // 32 chars boundary check (must succeed) — DEV-001: high-entropy only
        process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924';
        // SEC-011: non-dev boot also requires an SMS gateway URL.
        process.env.SMS_GATEWAY_URL = 'https://sms.example.test/send';
        // PERF-002: non-dev boot also requires an explicit TRUST_PROXY.
        process.env.TRUST_PROXY = 'true';
        assert.doesNotThrow(() => validateRuntimeEnv());
      } finally {
        process.env = prevEnv;
      }
    });

    await test(`2.3 JWT Secret: Rejects well-known placeholder secrets in mode: ${label}`, () => {
      const prevEnv = { ...process.env };
      try {
        if (mode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = mode;

        process.env.DEV_AUTH_ENABLED = 'false';

        process.env.JWT_SECRET = 'dev-secret-change-me';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

        process.env.JWT_SECRET = 'change-me-in-production';
        assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);
      } finally {
        process.env = prevEnv;
      }
    });

    await test(`2.4 JWT Secret: Rejects DEV_AUTH_ENABLED=true in mode: ${label}`, () => {
      const prevEnv = { ...process.env };
      try {
        if (mode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = mode;

        // Even with a strong 64-character high-entropy secret (DEV-001)
        process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924'.repeat(2);
        process.env.DEV_AUTH_ENABLED = 'true';
        assert.throws(() => validateRuntimeEnv(), /DEV_AUTH_ENABLED/);
      } finally {
        process.env = prevEnv;
      }
    });
  }

  await test('2.5 JWT Secret: Allows short secret & dev auth in development mode', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'development';
      process.env.JWT_SECRET = 'short';
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      process.env = prevEnv;
    }
  });

  await test('2.6 JWT Secret: Allows short secret in test mode', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'short';
      process.env.DEV_AUTH_ENABLED = 'false';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      process.env = prevEnv;
    }
  });

  // =========================================================================
  // CONTROL 3: WEBHOOK SSRF FILTERING & MANUAL REDIRECTS
  // =========================================================================
  console.log('\n--- Control 3: Webhook SSRF Filtering (isPrivateOrReservedAddr, DNS resolution, redirect: manual) ---');

  // Matrix of blocked addresses:
  const blockedAddresses = [
    // Loopback IPv4
    '127.0.0.1',
    '127.0.0.2',
    '127.1.2.3',
    '127.255.255.254',
    '127.255.255.255',

    // Cloud Metadata & Link-Local (169.254.0.0/16)
    '169.254.169.254',
    '169.254.1.1',
    '169.254.254.254',

    // RFC1918 Private IPv4
    '10.0.0.1',
    '10.255.255.254',
    '172.16.0.1',
    '172.20.10.5',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.1.100',
    '192.168.254.254',

    // CGNAT (100.64.0.0/10: 100.64.0.0 to 100.127.255.255)
    '100.64.0.0',
    '100.64.0.1',
    '100.64.255.255',
    '100.70.1.1',
    '100.100.100.100',
    '100.127.255.254',
    '100.127.255.255',

    // Bogons & Reserved IPv4
    '0.0.0.0',
    '0.1.2.3',
    '192.0.0.1',
    '192.0.2.1',       // TEST-NET-1
    '198.18.0.1',      // Benchmarking
    '198.19.255.255',  // Benchmarking
    '198.51.100.1',    // TEST-NET-2
    '203.0.113.1',     // TEST-NET-3
    '224.0.0.1',       // Multicast
    '239.255.255.255', // Multicast
    '240.0.0.1',       // Class E / Reserved
    '255.255.255.255', // Broadcast

    // IPv4-mapped IPv6 (dotted decimal)
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '::ffff:172.16.0.1',
    '::ffff:192.168.1.1',
    '::ffff:100.64.0.1',
    '::ffff:0.0.0.0',
    '::ffff:224.0.0.1',

    // IPv4-mapped IPv6 (hex-encoded)
    '::ffff:7f00:1',      // 127.0.0.1
    '::ffff:7f00:0001',   // 127.0.0.1 with leading zero
    '::ffff:a9fe:a9fe',   // 169.254.169.254
    '::ffff:0a00:0001',   // 10.0.0.1
    '::ffff:c0a8:0101',   // 192.168.1.1

    // IPv6 Special / Local / Reserved
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    '0:0:0:0:0:0:0:0',
    'fc00::1',            // Unique Local Address (ULA)
    'fc00:1::1',
    'fd00::1',
    'fd12:3456:789a::1',
    'fe80::1',            // Link-Local
    'fe80::2',
    'fe90::1',
    'fea0::1',
    'feb0::1',
    'ff00::1',            // Multicast
    'ff02::1',
    '100::',              // Discard prefix
    '2001:db8::1',        // Documentation
    '2001:db8:85a3::8a2e:370:7334'
  ];

  await test(`3.1 SSRF Filter: Blocks all ${blockedAddresses.length} private, loopback, CGNAT, metadata, and bogon addresses`, () => {
    const failedBlocks: string[] = [];
    for (const addr of blockedAddresses) {
      const blocked = isPrivateOrReservedAddr(addr);
      if (!blocked) {
        failedBlocks.push(addr);
      }
    }
    assert.deepEqual(failedBlocks, [], 'Expected all reserved/private addresses to be blocked');
  });

  // Public IP addresses that MUST NOT be falsely blocked:
  const allowedPublicAddresses = [
    '8.8.8.8',
    '8.8.4.4',
    '1.1.1.1',
    '93.184.216.34',     // example.com
    '142.250.190.46',    // google.com
    '100.63.255.255',    // Just below CGNAT range
    '100.128.0.0',       // Just above CGNAT range
    '100.128.0.1',       // Outside CGNAT
    '172.15.255.255',    // Outside RFC1918 (172.16-31)
    '172.32.0.1',        // Outside RFC1918
    '169.253.255.255',   // Outside link-local
    '169.255.0.1',       // Outside link-local
    '2606:4700:4700::1111', // Cloudflare DNS IPv6
    '2001:4860:4860::8888', // Google DNS IPv6
    '::ffff:8.8.8.8'     // Public IPv4 mapped into IPv6
  ];

  await test(`3.2 SSRF Filter: Correctly allows all ${allowedPublicAddresses.length} legitimate public addresses`, () => {
    const falselyBlocked: string[] = [];
    for (const addr of allowedPublicAddresses) {
      const blocked = isPrivateOrReservedAddr(addr);
      if (blocked) {
        falselyBlocked.push(addr);
      }
    }
    assert.deepEqual(falselyBlocked, [], 'Legitimate public addresses must NOT be falsely blocked');
  });

  // 3.3 assertSafeUrl rejects non-HTTPS in production
  await test('3.3 SSRF URL Guard: Rejects plain http:// in production', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const webhooks = new WebhooksService({} as any, { registerHandler: () => {} } as any);

      await assert.rejects(
        () => webhooks.assertSafeUrl('http://example.com/webhook'),
        (err: any) => err instanceof HttpException && err.getStatus() === 400 && (err.getResponse() as any)?.code === 'WEBHOOK_URL_HTTPS_REQUIRED'
      );

      await assert.rejects(
        () => webhooks.assertSafeUrl('http://localhost:3000/webhook'),
        (err: any) => err instanceof HttpException && err.getStatus() === 400 && (err.getResponse() as any)?.code === 'WEBHOOK_URL_HTTPS_REQUIRED'
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // 3.4 assertSafeUrl rejects target hostnames pointing to private IP literals
  await test('3.4 SSRF URL Guard: Rejects IP literals targeting private/loopback/metadata', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const webhooks = new WebhooksService({} as any, { registerHandler: () => {} } as any);

      const dangerousUrls = [
        'https://127.0.0.1/webhook',
        'https://169.254.169.254/latest/meta-data/',
        'https://10.0.0.1/hook',
        'https://192.168.1.1/hook',
        'https://172.16.0.1/hook',
        'https://100.64.0.1/hook',
        'https://[::ffff:127.0.0.1]/hook',
        'https://[::ffff:7f00:1]/hook',
        'https://[fe80::1]/hook',
        'https://[fc00::1]/hook',
        'https://[::1]/hook'
      ];

      for (const u of dangerousUrls) {
        await assert.rejects(
          () => webhooks.assertSafeUrl(u, false),
          (err: any) => err instanceof HttpException && err.getStatus() === 400 && (err.getResponse() as any)?.code === 'WEBHOOK_URL_BLOCKED',
          `URL ${u} should be rejected as WEBHOOK_URL_BLOCKED`
        );
      }
    } finally {
      process.env = prevEnv;
    }
  });

  // 3.5 assertSafeUrl with requireDnsResolution=true tests DNS re-resolution at delivery
  await test('3.5 SSRF DNS Resolution: assertSafeUrl re-resolves DNS and blocks private resolutions', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const webhooks = new WebhooksService({} as any, { registerHandler: () => {} } as any);

      // Testing invalid / unresolvable domain
      await assert.rejects(
        () => webhooks.assertSafeUrl('https://this-domain-definitely-does-not-exist-xyz123.com/hook', true),
        (err: any) => err instanceof Error,
        'Should reject unresolvable domains at delivery time'
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // 3.6 Inspect deliver() implementation to verify redirect: 'manual' + DNS pinning
  // NOTE (6.18): the redirect:'manual' guarantee is now ALSO proven behaviorally
  // by 3.10 below; this source check stays as a belt-and-braces guard for the
  // delivery-time re-validation, pinning, and pinned_ips persistence strings.
  await test('3.6 SSRF Manual Redirect: Verify deliver() uses redirect: manual in source', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const sourcePath = path.join(__dirname, '..', 'src', 'modules', 'integrations', 'webhooks.service.ts');
    const content = fs.readFileSync(sourcePath, 'utf8');

    assert.ok(
      content.includes("redirect: 'manual'"),
      "webhooks.service.ts deliver() must specify redirect: 'manual' to prevent SSRF via open redirects"
    );
    assert.ok(
      content.includes('await this.assertSafeUrl(ep.url, true)'),
      'webhooks.service.ts deliver() must re-validate URL & DNS with requireDnsResolution=true before fetch'
    );
    assert.ok(
      content.includes('verifyPinnedIps'),
      'webhooks.service.ts deliver() must enforce DNS pinning via verifyPinnedIps'
    );
    assert.ok(
      content.includes('pinned_ips'),
      'webhooks.service.ts register() must persist pinned_ips at registration'
    );
  });

  // 3.7 DNS pinning enforcement: drift / non-resolution blocks delivery
  await test('3.7 SSRF DNS Pinning: verifyPinnedIps blocks resolution drift', () => {
    const webhooks = new WebhooksService({} as any, { registerHandler: () => {} } as any);

    // Same resolution → allowed.
    webhooks.verifyPinnedIps(['93.184.216.34'], ['93.184.216.34']);
    webhooks.verifyPinnedIps(['93.184.216.34', '1.1.1.1'], ['93.184.216.34']);

    // New IP not in the pinned set → blocked (rebinding).
    assert.throws(
      () => webhooks.verifyPinnedIps(['93.184.216.34'], ['93.184.216.34', '8.8.8.8']),
      /changed since registration/
    );
    assert.throws(
      () => webhooks.verifyPinnedIps(['93.184.216.34'], ['8.8.8.8']),
      /changed since registration/
    );

    // Hostname stopped resolving → blocked.
    assert.throws(
      () => webhooks.verifyPinnedIps(['93.184.216.34'], []),
      /no longer resolves/
    );

    // Legacy endpoints without pins keep working (back-compat).
    webhooks.verifyPinnedIps(null, ['8.8.8.8']);
    webhooks.verifyPinnedIps([], []);
  });

  // qa-19 (6.18) behavioral tooling: a local HTTP sink bound to 127.0.0.1:0
  // that counts every request it receives, a fetch spy factory, and a
  // WebhooksService subclass exposing deliver() so the SSRF cases below can
  // run without a Postgres DataSource (recordResult no-ops without one).
  interface LocalSink {
    port: number;
    requests: number;
    close: () => Promise<void>;
  }

  function startLocalSink(
    onRequest?: (req: http.IncomingMessage, res: http.ServerResponse) => void
  ): Promise<LocalSink> {
    let requests = 0;
    const server = http.createServer((req, res) => {
      requests += 1;
      if (onRequest) {
        onRequest(req, res);
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"received":true}');
    });
    return new Promise<LocalSink>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          server.close();
          reject(new Error('Failed to bind local webhook sink on 127.0.0.1:0'));
          return;
        }
        resolve({
          port: addr.port,
          get requests() {
            return requests;
          },
          close: () => new Promise<void>((res) => server.close(() => res()))
        });
      });
    });
  }

  function makeFetchSpy(): { readonly impl: typeof fetch; getCalls: () => number } {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      // Never expected to be reached; fabricate a 2xx Response if it is.
      return { status: 200, ok: true } as unknown as Response;
    }) as unknown as typeof fetch;
    return { impl, getCalls: () => calls };
  }

  class ExposedWebhooksService extends WebhooksService {
    constructor(fetchImpl?: typeof fetch, dnsLookup?: typeof lookup) {
      super({} as any, { registerHandler: () => {} } as any, undefined, undefined, fetchImpl, dnsLookup);
    }

    exposeDeliver(
      tenantId: string,
      ep: { id: string; url: string; secret: string; slug: string; pinnedIps?: string[] | null },
      event: string,
      data: Record<string, unknown>,
      deliveryId: string
    ): Promise<void> {
      return this.deliver(tenantId, ep, event, data, deliveryId);
    }
  }

  // 3.8 Behavioral: a loopback endpoint in production is rejected at delivery
  // BEFORE any network I/O — the injected fetch spy is never invoked and the
  // local sink receives zero requests, proving zero traffic end-to-end.
  await test('3.8 SSRF Behavioral: Loopback endpoint rejected at delivery with zero network traffic', async () => {
    const prevEnv = { ...process.env };
    let sink: LocalSink | undefined;
    try {
      process.env.NODE_ENV = 'production';
      sink = await startLocalSink();
      const sinkPort = sink.port;
      const fetchSpy = makeFetchSpy();
      const service = new ExposedWebhooksService(fetchSpy.impl);

      await assert.rejects(
        () =>
          service.exposeDeliver(
            'tenant-1',
            { id: 'ep-1', url: `https://127.0.0.1:${sinkPort}/hook`, secret: 'test-secret', slug: 'shop' },
            'test.event',
            {},
            'delivery-1'
          ),
        (err: any) =>
          err instanceof HttpException &&
          err.getStatus() === 400 &&
          (err.getResponse() as any)?.code === 'WEBHOOK_URL_BLOCKED',
        'deliver must reject the loopback endpoint as WEBHOOK_URL_BLOCKED'
      );

      assert.equal(fetchSpy.getCalls(), 0, 'fetch must never be invoked for a blocked endpoint');
      assert.equal(sink.requests, 0, 'sink must receive zero requests — no network traffic is produced');
    } finally {
      await sink?.close();
      process.env = prevEnv;
    }
  });

  // 3.9 Behavioral: DNS rebinding between registration and delivery. The
  // resolver pins a public IP at registration; when the attacker flips it to
  // loopback afterwards, deliver() rejects BEFORE fetch (assertSafeUrl's
  // delivery-time re-resolution). Flipping to a DIFFERENT public IP is also
  // rejected (verifyPinnedIps drift) — in both cases fetch is never called.
  await test('3.9 SSRF Behavioral: DNS rebinding between registration and delivery blocks fetch', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const fetchSpy = makeFetchSpy();
      const dnsCalls: string[] = [];
      let currentIps: string[] = ['93.184.216.34']; // example.com at registration
      const dnsSpy = (async (host: string) => {
        dnsCalls.push(host);
        return currentIps.map((address) => ({ address, family: 4 }));
      }) as unknown as typeof lookup;
      const service = new ExposedWebhooksService(fetchSpy.impl, dnsSpy);

      const endpoint = await service.register('tenant-1', 'https://a.example.com/hook');
      const pinned = (await service.list('tenant-1')).find((ep) => ep.id === endpoint.id)?.pinnedIps;
      assert.deepEqual(pinned, ['93.184.216.34'], 'register() must pin the IPs resolved at registration');

      const epForDelivery = {
        id: endpoint.id,
        url: 'https://a.example.com/hook',
        secret: endpoint.secret,
        slug: 'shop',
        pinnedIps: pinned
      };

      // Attacker rebinds the hostname to loopback after registration.
      currentIps = ['127.0.0.1'];
      await assert.rejects(
        () => service.exposeDeliver('tenant-1', epForDelivery, 'test.event', {}, 'delivery-1'),
        (err: any) =>
          err instanceof HttpException &&
          err.getStatus() === 400 &&
          (err.getResponse() as any)?.code === 'WEBHOOK_URL_BLOCKED',
        'delivery-time DNS re-resolution must block the rebinding to loopback'
      );

      // Rebinding to a DIFFERENT public IP must also never deliver: DNS pinning blocks drift.
      currentIps = ['8.8.8.8'];
      await assert.rejects(
        () => service.exposeDeliver('tenant-1', epForDelivery, 'test.event', {}, 'delivery-2'),
        /changed since registration/,
        'DNS pinning must block rebinding to another public IP'
      );

      assert.equal(fetchSpy.getCalls(), 0, 'fetch must never be invoked when DNS rebinds');
      assert.equal(
        dnsCalls.filter((h) => h === 'a.example.com').length,
        3,
        'register + two delivery-time re-resolutions must all consult DNS'
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // 3.10 Behavioral: with redirect:'manual', a 302 is surfaced as a failed
  // delivery instead of being followed. The redirecting sink gets exactly one
  // request and the redirect target zero — behaviorally superseding 3.6's
  // source sniff for redirect:'manual'.
  await test('3.10 SSRF Behavioral: 3xx redirects are NOT followed (redirect: manual)', async () => {
    const prevEnv = { ...process.env };
    let redirectSink: LocalSink | undefined;
    let targetSink: LocalSink | undefined;
    try {
      process.env.NODE_ENV = 'development';
      targetSink = await startLocalSink();
      const targetUrl = `http://127.0.0.1:${targetSink.port}/secret`;
      redirectSink = await startLocalSink((_req, res) => {
        res.statusCode = 302;
        res.setHeader('Location', targetUrl);
        res.end();
      });
      // Real global fetch (no spy) so the shipped implementation is exercised.
      const service = new ExposedWebhooksService();
      const endpoint = await service.register('tenant-1', `http://127.0.0.1:${redirectSink.port}/hook`);

      await assert.rejects(
        () =>
          service.exposeDeliver(
            'tenant-1',
            { id: endpoint.id, url: endpoint.url, secret: endpoint.secret, slug: 'shop' },
            'test.event',
            {},
            'delivery-1'
          ),
        (err: any) => err instanceof Error && /^HTTP 302$/.test(err.message),
        'deliver must reject the 302 instead of following it'
      );

      assert.equal(redirectSink.requests, 1, 'the redirecting sink must receive exactly one delivery');
      assert.equal(targetSink.requests, 0, 'the redirect target must receive zero requests');
    } finally {
      await redirectSink?.close();
      await targetSink?.close();
      process.env = prevEnv;
    }
  });

  // 3.11 Behavioral: registration-time DNS blocking — a hostname resolving to
  // a private address must be rejected and must never be stored.
  await test('3.11 SSRF Behavioral: Registration rejects hostnames resolving to private addresses', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const dnsSpy = (async (_host: string) => [{ address: '192.168.1.10', family: 4 }]) as unknown as typeof lookup;
      const service = new ExposedWebhooksService(undefined, dnsSpy);

      await assert.rejects(
        () => service.register('tenant-1', 'https://shop.example.com/hook'),
        (err: any) =>
          err instanceof HttpException &&
          err.getStatus() === 400 &&
          (err.getResponse() as any)?.code === 'WEBHOOK_URL_BLOCKED',
        'register must reject hostnames resolving to private addresses'
      );

      assert.equal((await service.list('tenant-1')).length, 0, 'a blocked hostname must never be registered');
    } finally {
      process.env = prevEnv;
    }
  });

  // =========================================================================
  // CONTROL 4: ELEVATION TOKEN SINGLE-USE ENFORCEMENT
  // =========================================================================
  console.log('\n--- Control 4: Elevation Token Single-Use Enforcement (PinService.checkElevation) ---');

  const otp = new OtpService({ send: async () => {} });
  const auth = new AuthService();
  const pin = new PinService(otp, jwt, auth);

  await auth.setManagerPin('+923001234567', '5555');
  const tenantA = '11111111-1111-4111-8111-111111111111';
  const tenantB = '22222222-2222-4222-8222-222222222222';

  // 4.1 Token single-use enforcement: first consume=true returns true, second returns false
  await test('4.1 Elevation Token: Strictly single-use; rejects reuse on 2nd attempt', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);
    assert.ok(token);

    // 1st consumption succeeds
    const firstCheck = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(firstCheck, true, 'First consumption must return true');

    // 2nd consumption MUST FAIL
    const secondCheck = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(secondCheck, false, 'Second consumption must return false (single-use burned)');

    // 3rd attempt peek also fails because token was burned
    const thirdCheck = pin.checkElevation(token, 'pos_sensitive', tenantA, false);
    assert.equal(thirdCheck, false, 'Peek after burn must return false');
  });

  // 4.2 Peek (consume=false) does not burn token
  await test('4.2 Elevation Token: Peek (consume=false) does not consume or burn token', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);

    // Multiple peeks succeed
    for (let i = 0; i < 5; i++) {
      const peekResult = pin.checkElevation(token, 'pos_sensitive', tenantA, false);
      assert.equal(peekResult, true, `Peek #${i + 1} must return true without burning`);
    }

    // Subsequent consume=true succeeds
    const consumeResult = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(consumeResult, true, 'Subsequent consume=true must succeed');

    // Next consume fails
    const reConsumeResult = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(reConsumeResult, false, 'Subsequent attempt must fail');
  });

  // 4.3 Purpose mismatch rejection
  await test('4.3 Elevation Token: Rejects purpose mismatch', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);

    const checkOtherPurpose = pin.checkElevation(token, 'admin_settings', tenantA, false);
    assert.equal(checkOtherPurpose, false, 'Elevation token for pos_sensitive must reject admin_settings');

    // Correct purpose still succeeds (token wasn't consumed)
    const checkCorrect = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(checkCorrect, true);
  });

  // 4.4 Tenant isolation mismatch rejection
  await test('4.4 Elevation Token: Rejects cross-tenant elevation attempt', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);

    const checkTenantB = pin.checkElevation(token, 'pos_sensitive', tenantB, false);
    assert.equal(checkTenantB, false, 'Elevation token for tenantA must reject tenantB');

    // Correct tenant still succeeds
    const checkTenantA = pin.checkElevation(token, 'pos_sensitive', tenantA, true);
    assert.equal(checkTenantA, true);
  });

  // 4.5 Malformed and tampered elevation tokens rejected
  await test('4.5 Elevation Token: Rejects missing, malformed, or tampered elevation tokens', async () => {
    assert.equal(pin.checkElevation(undefined, 'pos_sensitive'), false);
    assert.equal(pin.checkElevation('', 'pos_sensitive'), false);
    assert.equal(pin.checkElevation('invalid.jwt.token', 'pos_sensitive'), false);

    // Non-elevation token (elev !== true)
    const nonElevToken = jwt.sign({ sub: '03001234567', tenant_id: tenantA, purpose: 'pos_sensitive' });
    assert.equal(pin.checkElevation(nonElevToken, 'pos_sensitive', tenantA), false);
  });

  // 4.6 Elevation token missing jti claim (Adversarial Edge Case Analysis)
  await test('4.6 Elevation Token Edge Case: Token without jti claim is rejected', async () => {
    const tokenNoJti = jwt.sign({ sub: '03001234567', elev: true, purpose: 'pos_sensitive' });
    const check1 = pin.checkElevation(tokenNoJti, 'pos_sensitive', undefined, true);
    const check2 = pin.checkElevation(tokenNoJti, 'pos_sensitive', undefined, true);
    assert.equal(check1, false, 'Token missing jti claim must be rejected');
    assert.equal(check2, false, 'Token missing jti claim must be rejected');
  });

  // 4.7 Concurrency Stress Test: 100 concurrent attempts with the exact same token
  await test('4.7 Elevation Token Concurrency Stress: 100 concurrent consumers, EXACTLY 1 succeeds', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);

    const promises = Array.from({ length: 100 }, () => {
      return Promise.resolve().then(() => pin.checkElevation(token, 'pos_sensitive', tenantA, true));
    });

    const outcomes = await Promise.all(promises);
    const successes = outcomes.filter((res) => res === true).length;
    const failures = outcomes.filter((res) => res === false).length;

    assert.equal(successes, 1, `Exactly 1 concurrent attempt must succeed, got ${successes}`);
    assert.equal(failures, 99, `Exactly 99 concurrent attempts must fail, got ${failures}`);
  });

  // 4.8 High-volume lifecycle stress test: 500 distinct tokens
  await test('4.8 Elevation Token Stress: 500 unique tokens sequentially verified and burned', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 500; i++) {
      tokens.push(await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA));
    }

    // All 500 consume successfully once
    for (const t of tokens) {
      assert.equal(pin.checkElevation(t, 'pos_sensitive', tenantA, true), true);
    }

    // All 500 fail second consume
    for (const t of tokens) {
      assert.equal(pin.checkElevation(t, 'pos_sensitive', tenantA, true), false);
    }
  });

  // 4.9 Pass-4 checkElevationAsync single-use consumption
  await test('4.9 Elevation Token Async (P4-H01): checkElevationAsync consumes once and blocks replay', async () => {
    const token = await pin.verify('03001234567', '5555', 'pos_sensitive', tenantA);
    const first = await pin.checkElevationAsync(token, 'pos_sensitive', tenantA, true);
    const second = await pin.checkElevationAsync(token, 'pos_sensitive', tenantA, true);
    assert.equal(first, true, 'First async consumption must succeed');
    assert.equal(second, false, 'Second async consumption must be rejected');
  });

  // =========================================================================
  // CONTROL 5: PASS-5 PRODUCTION HARDENING & MULTI-REPLICA READINESS
  // =========================================================================
  console.log('\n--- Control 5: Pass-5 Production Hardening (P5-B01..P5-B06) ---');

  // 5.1 OTP Cooldown (P5-B03 / PR4-01)
  await test('5.1 OTP Cooldown: Enforces 60-second cooldown between requests for same phone', async () => {
    const testOtp = new OtpService({ send: async () => {} });
    const phoneA = '03009991111';
    const phoneB = '03009992222';
    const r1 = await testOtp.request(phoneA, 'login');
    assert.ok(r1.expiresIn > 0);

    // Immediate 2nd request for same phone must be rejected (429)
    await assert.rejects(async () => {
      await testOtp.request(phoneA, 'login');
    }, (err: any) => err instanceof HttpException && err.getStatus() === 429);

    // Request for distinct phone must succeed without cooldown conflict
    const r2 = await testOtp.request(phoneB, 'login');
    assert.ok(r2.expiresIn > 0);
  });

  // 5.2 OTP Atomic Lockout (P5-B04 / PR4-01)
  await test('5.2 OTP Verification: Locks out after 3 failed attempts', async () => {
    const testOtp = new OtpService({ send: async () => {} });
    const phoneC = '03009993333';
    const r3 = await testOtp.request(phoneC, 'login');
    assert.ok(r3.devCode);

    // 3 wrong attempts
    assert.equal(await testOtp.peekVerify(phoneC, 'login', '000000'), false);
    assert.equal(await testOtp.peekVerify(phoneC, 'login', '000001'), false);
    assert.equal(await testOtp.peekVerify(phoneC, 'login', '000002'), false);

    // 4th attempt with correct code must fail due to 3-attempt lockout
    assert.equal(await testOtp.peekVerify(phoneC, 'login', r3.devCode!), false);
  });

  // 5.3 Catalog Media Validation (P5-B05 / PR4-03)
  // Image hosts must satisfy BOTH @IsUrl (TLD required) and
  // IMAGE_HOST_ALLOWLIST_RE (default S3 host / localhost /
  // PUBLIC_MEDIA_BASE_URL), so each fixture below uses the default S3
  // host — otherwise the allowlist, not the validator under test, rejects.
  await test('5.3 Catalog Media: Enforces array limit (10), HTTPS protocol, and valid image extension', async () => {
    // Valid product
    const valid = plainToInstance(CreateProductDto, {
      name: 'Kameez Shalwar',
      images: ['https://storage.clothmarket.pk/images/suit.jpg', 'https://storage.clothmarket.pk/images/suit.png']
    });
    const validErrors = await validate(valid);
    assert.equal(validErrors.length, 0);

    // Invalid: array exceeds 10
    const tooMany = plainToInstance(CreateProductDto, {
      name: 'Too Many Images',
      images: Array.from({ length: 11 }, (_, i) => `https://storage.clothmarket.pk/img-${i}.jpg`)
    });
    const tooManyErrors = await validate(tooMany);
    assert.ok(tooManyErrors.some((e) => e.property === 'images'));

    // Invalid: bad protocol or extension
    const badExt = plainToInstance(CreateProductDto, {
      name: 'Bad Ext',
      images: ['javascript:alert(1)', 'https://storage.clothmarket.pk/malware.exe']
    });
    const badExtErrors = await validate(badExt);
    assert.ok(badExtErrors.some((e) => e.property === 'images'));
  });

  // 5.3b adm-16: dispute remedy / moderation / bulk DTO validation
  await test('5.3b adm-16: remedy/moderate/bulk DTOs validate and reject bad payloads', async () => {
    const goodRemedy = plainToInstance(RemedyReportDto, { action: 'refund', amount_paisa: 50000, note: 'x' });
    assert.equal((await validate(goodRemedy)).length, 0);
    const badRemedy = plainToInstance(RemedyReportDto, { action: 'delete', amount_paisa: 0 });
    const badRemedyErrors = await validate(badRemedy);
    assert.ok(badRemedyErrors.some((e) => e.property === 'action'));
    assert.ok(badRemedyErrors.some((e) => e.property === 'amount_paisa'));

    const goodRuling = plainToInstance(ResolveReportDto, { action: 'resolve', ruling: 'ruled_buyer' });
    assert.equal((await validate(goodRuling)).length, 0);
    const badRuling = plainToInstance(ResolveReportDto, { action: 'resolve', ruling: 'ruled_nobody' });
    assert.ok((await validate(badRuling)).some((e) => e.property === 'ruling'));

    const goodMod = plainToInstance(ModerateReportDto, { action: 'ban', note: 'x' });
    assert.equal((await validate(goodMod)).length, 0);
    const badMod = plainToInstance(ModerateReportDto, { action: 'nuke' });
    assert.ok((await validate(badMod)).some((e) => e.property === 'action'));

    const goodBulk = plainToInstance(BulkReportsDto, {
      ids: ['00000000-0000-4000-8000-000000000001'], action: 'resolve'
    });
    assert.equal((await validate(goodBulk)).length, 0);
    const badBulkIds = plainToInstance(BulkReportsDto, { ids: ['not-a-uuid'], action: 'resolve' });
    assert.ok((await validate(badBulkIds)).some((e) => e.property === 'ids'));
    const tooManyBulk = plainToInstance(BulkReportsDto, {
      ids: Array.from({ length: 101 }, () => '00000000-0000-4000-8000-000000000001'), action: 'dismiss'
    });
    assert.ok((await validate(tooManyBulk)).some((e) => e.property === 'ids'));
  });

  // 5.4 Catalog Presigned URL Generation (P5-B05 / PR4-03)
  await test('5.4 Catalog Presigned URL: Generates signed upload URL and public CDN URL', async () => {
    const catalogService = new CatalogService({} as CatalogRepository);
    const presignedDto = plainToInstance(PresignedMediaUrlDto, {
      filename: 'summer-collection.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1024 * 1024
    });
    const presigned = await catalogService.generatePresignedMediaUrl(tenantA, presignedDto);
    assert.ok(presigned.uploadUrl.includes('X-Amz-Signature='));
    assert.ok(presigned.publicUrl.includes(`tenants/${tenantA}/products/`));
    assert.equal(presigned.headers['Content-Type'], 'image/jpeg');
    assert.equal(presigned.expiresIn, 900);
  });

  // 5.4b DEV-017: local media upload fails closed outside development
  await test('5.4b DEV-017: saveLocalMedia rejects with 503 in production without opt-in flag', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.LOCAL_MEDIA_UPLOAD_ENABLED;
      const svc = new CatalogService({} as CatalogRepository);
      await assert.rejects(
        svc.saveLocalMedia(tenantA, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 1 }),
        (err: unknown) => {
          assert.ok(err instanceof HttpException);
          assert.equal(err.getStatus(), 503);
          assert.equal((err.getResponse() as { code?: string })?.code, 'LOCAL_MEDIA_DISABLED');
          return true;
        }
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // 5.4c DEV-017: staging is also non-dev; the explicit flag opts back in
  await test('5.4c DEV-017: staging rejected (503) and LOCAL_MEDIA_UPLOAD_ENABLED=true opts back in', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'staging';
      delete process.env.LOCAL_MEDIA_UPLOAD_ENABLED;
      const svc = new CatalogService({} as CatalogRepository);
      await assert.rejects(
        () => svc.saveLocalMedia(tenantA, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 1 }),
        (err: unknown) => err instanceof HttpException && err.getStatus() === 503
      );

      process.env.LOCAL_MEDIA_UPLOAD_ENABLED = 'true';
      // With the flag the guard passes: the same call now fails input
      // validation (missing file) instead of 503, proving the 503 came from
      // the guard. No file is written to disk by these tests.
      await assert.rejects(
        () => svc.saveLocalMedia(tenantA, undefined),
        (err: unknown) => err instanceof BadRequestException
      );
    } finally {
      process.env = prevEnv;
    }
  });

  // 5.4d DEV-017: development and test keep local upload enabled by default
  await test('5.4d DEV-017: development and test keep local upload enabled without the flag', async () => {
    const prevEnv = { ...process.env };
    try {
      const svc = new CatalogService({} as CatalogRepository);
      for (const env of ['development', 'test']) {
        process.env.NODE_ENV = env;
        delete process.env.LOCAL_MEDIA_UPLOAD_ENABLED;
        // Guard passes: failure is input validation (missing file), not 503.
        await assert.rejects(
          () => svc.saveLocalMedia(tenantA, undefined),
          (err: unknown) => err instanceof BadRequestException
        );
      }
    } finally {
      process.env = prevEnv;
    }
  });

  // 5.5 Rate Limit Middleware Route Tiering & Eviction (P5-B02 / PR4-01)
  await test('5.5 Rate Limiter: Routes partitioned by tier and provides eviction method', async () => {
    const rl = new RateLimitMiddleware(undefined);
    let strictAllowed = false;
    let standardAllowed = false;
    rl.use({ originalUrl: '/auth/otp/request', ip: '192.168.1.1' }, {}, () => { strictAllowed = true; });
    rl.use({ originalUrl: '/catalog/products', ip: '192.168.1.1' }, {}, () => { standardAllowed = true; });
    assert.ok(strictAllowed);
    assert.ok(standardAllowed);
    const pruned = await rl.pruneExpiredBuckets();
    assert.equal(typeof pruned, 'number');
  });

  // PERF-002: identity-keyed buckets for verified Bearer tokens, IP fallback
  // for garbage tokens, and the dedicated checkout tier.
  await test('5.5a PERF-002 identity keying: verified sub shares one bucket across IPs; garbage token falls back to IP; checkout tier split', () => {
    const jwt = new JwtService({ secret: 'e3b0c44298fc1c149afbf4c8996fb924', signOptions: { algorithm: 'HS256' } });
    const rlIdentity = new RateLimitMiddleware(undefined, jwt);
    const token = jwt.sign({ sub: 'user-1' });
    rlIdentity.use({ originalUrl: '/auth/otp/request', ip: '10.0.0.1', headers: { authorization: 'Bearer ' + token } }, {}, () => {});
    rlIdentity.use({ originalUrl: '/auth/otp/request', ip: '10.0.0.2', headers: { authorization: 'Bearer ' + token } }, {}, () => {});
    const identityKeys = [...(rlIdentity as any).hits.keys()];
    assert.equal(identityKeys.filter((k: string) => k.startsWith('u:user-1:')).length, 1);
    rlIdentity.use({ originalUrl: '/auth/otp/request', ip: '10.0.0.1', headers: { authorization: 'Bearer nonsense' } }, {}, () => {});
    const fallbackKeys = [...(rlIdentity as any).hits.keys()];
    assert.ok(fallbackKeys.includes('10.0.0.1:strict'));
    const rlCheckout = new RateLimitMiddleware(undefined, jwt);
    rlCheckout.use({ originalUrl: '/pos/carts/x/checkout', ip: '10.0.0.1' }, {}, () => {});
    const checkoutKeys = [...(rlCheckout as any).hits.keys()];
    assert.ok(checkoutKeys.some((k: string) => k.endsWith(':checkout')));
  });

  // 5.5b PERF-025: hard cap keeps the in-memory fallback map bounded.
  await test('5.5b PERF-025: in-memory fallback map is hard-capped at 10000 keys', () => {
    const rlCap = new RateLimitMiddleware(undefined);
    for (let i = 0; i < 10010; i++) {
      const ip = '10.' + Math.floor(i / 254) + '.' + (i % 254) + '.1';
      rlCap.use({ originalUrl: '/catalog/products', ip }, {}, () => {});
    }
    assert.equal(rlCap.memoryBucketCount, 10000);
  });

  // 5.5c PERF-025: true LRU via Map insertion order — an active key survives
  // the cap while an older idle key is evicted.
  await test('5.5c PERF-025: recently-used key survives the hard cap eviction (true LRU)', () => {
    const prevEnv = { ...process.env };
    try {
      process.env.RATE_LIMIT_MAX = '3';
      const rlLru = new RateLimitMiddleware(undefined);
      rlLru.use({ originalUrl: '/catalog/products', ip: '192.168.9.1' }, {}, () => {});
      rlLru.use({ originalUrl: '/catalog/products', ip: '192.168.9.1' }, {}, () => {});
      for (let i = 0; i < 9998; i++) {
        const ip = '10.' + Math.floor(i / 254) + '.' + (i % 254) + '.1';
        rlLru.use({ originalUrl: '/catalog/products', ip }, {}, () => {});
      }
      // ipA is touched AFTER the flood: delete+set moves it to the end of the
      // insertion order, so it can never be the LRU victim.
      let allowed = false;
      rlLru.use({ originalUrl: '/catalog/products', ip: '192.168.9.1' }, {}, () => { allowed = true; });
      assert.ok(allowed);
      assert.equal(rlLru.memoryBucketCount, 9999);
      // Two more distinct IPs: the second forces one LRU eviction — the first
      // flood key, not ipA.
      rlLru.use({ originalUrl: '/catalog/products', ip: '10.99.99.1' }, {}, () => {});
      rlLru.use({ originalUrl: '/catalog/products', ip: '10.99.99.2' }, {}, () => {});
      assert.equal(rlLru.memoryBucketCount, 10000);
      // ipA survived with count=3: the next request must hit the 429 path.
      const res = {
        statusCode: 0,
        status(c: number) {
          this.statusCode = c;
          return this;
        },
        setHeader() {
          return this;
        },
        json() {
          return this;
        }
      };
      rlLru.use({ originalUrl: '/catalog/products', ip: '192.168.9.1' }, res, () => {});
      assert.equal(res.statusCode, 429);
    } finally {
      process.env = prevEnv;
    }
  });

  // 5.5d PERF-025: the sweep prunes expired in-memory buckets independent of
  // the current env (RATE_LIMIT_WINDOW_MS min is 1000).
  await test('5.5d PERF-025: pruneMemoryBuckets drops entries past their own window', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.RATE_LIMIT_WINDOW_MS = '1000';
      const rlSweep = new RateLimitMiddleware(undefined);
      rlSweep.use({ originalUrl: '/catalog/products', ip: '192.168.9.2' }, {}, () => {});
      assert.equal(rlSweep.memoryBucketCount, 1);
      await new Promise((r) => setTimeout(r, 1100));
      assert.equal(rlSweep.pruneMemoryBuckets(), 1);
      assert.equal(rlSweep.memoryBucketCount, 0);
    } finally {
      process.env = prevEnv;
    }
  });

  // 5.6 Gateway Boundaries & Timeouts (P5-B06 / PR4-02)
  await test('5.6 Courier Gateway: fail-closed booking, no fabricated tracking data', async () => {
    // shp-02: pin the invariant — no COURIER_GATEWAY_URL / global fetch for
    // the fallback asserts (a dev shell exporting the var would hit a live
    // gateway and fail these deterministically).
    const prevCourierUrl = process.env.COURIER_GATEWAY_URL;
    const prevFetch = globalThis.fetch;
    delete process.env.COURIER_GATEWAY_URL;
    try {
      const shipping = new ShippingService(
        // shp-03 (2.16): bookCourier resolves the provider catalog from the
        // shipping seam — no provider and no COURIER_GATEWAY_URL here, so the
        // fail-closed assertions below still hold.
        { findCourierProvider: async () => undefined } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        undefined
      );
      const booking = await shipping.bookCourier({
        tenantId: tenantA,
        orderId: 'ord-123',
        courier: 'Leopards',
        trackingNo: 'LEO-998877'
      });
      assert.equal(booking.booked, false);
      assert.equal(booking.gateway, 'manual_fallback');
      assert.equal(booking.courierTrackingNo, 'LEO-998877');

      // shp-02: no synthesized tracking number when the caller supplies none
      const bookingNoNumber = await shipping.bookCourier({
        tenantId: tenantA,
        orderId: 'ord-124',
        courier: 'Leopards'
      });
      assert.equal(bookingNoNumber.booked, false);
      assert.equal(bookingNoNumber.gateway, 'manual_fallback');
      assert.equal(bookingNoNumber.courierTrackingNo, '');

      // shp-02: fabricated 'in_transit' tracking fallback is gone for good
      assert.equal(typeof (shipping as any).trackShipment, 'undefined');

      // shp-02: a 2xx gateway response without a tracking number does not
      // fabricate one — merchant number (if any) passes through, else ''.
      process.env.COURIER_GATEWAY_URL = 'http://courier.invalid/book';
      (globalThis as any).fetch = async () =>
        ({ ok: true, status: 200, json: async () => ({}) }) as any;
      const bookedOk = await shipping.bookCourier({
        tenantId: tenantA,
        orderId: 'ord-125',
        courier: 'Leopards',
        trackingNo: 'LEO-777'
      });
      assert.equal(bookedOk.booked, true);
      assert.equal(bookedOk.courierTrackingNo, 'LEO-777');

      // shp-02: 2xx with no trackingNo AND no caller number returns '' —
      // the exact fabrication-removal edge this finding is about.
      const bookedOkNoNumber = await shipping.bookCourier({
        tenantId: tenantA,
        orderId: 'ord-126',
        courier: 'Leopards'
      });
      assert.equal(bookedOkNoNumber.booked, true);
      assert.equal(bookedOkNoNumber.courierTrackingNo, '');
    } finally {
      (globalThis as any).fetch = prevFetch;
      if (prevCourierUrl === undefined) delete process.env.COURIER_GATEWAY_URL;
      else process.env.COURIER_GATEWAY_URL = prevCourierUrl;
    }
  });

  // =========================================================================
  // Control 6: ADM-04 platform-admin per-request re-validation
  // =========================================================================
  const ADMIN_SUB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  function makeRes() {
    const captured: { status?: number; body?: any } = {};
    const res: any = {
      status: (s: number) => {
        captured.status = s;
        return res;
      },
      setHeader: () => res,
      json: (b: any) => {
        captured.body = b;
        return res;
      }
    };
    return { res, captured };
  }
  const adminToken = jwt.sign({ sub: ADMIN_SUB, role: 'admin', is_platform_admin: true, typ: 'access' });
  const adminReq = (url: string) => ({ originalUrl: url, headers: { authorization: `Bearer ${adminToken}` } });
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  await test('6.1 Admin re-validation: healthy active admin passes', async () => {
    const fakeDs: any = { query: async () => [{ status: 'active', is_platform_admin: true }] };
    const mw = new TenantMiddleware(jwt, fakeDs);
    let seenRole: string | undefined;
    let nextCalls = 0;
    const { res, captured } = makeRes();
    mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
      nextCalls += 1;
      seenRole = getTenantContext()?.role;
    });
    await settle();
    assert.equal(nextCalls, 1);
    assert.equal(seenRole, 'admin');
    assert.equal(captured.status, undefined);
  });

  await test('6.2 Admin re-validation: blocked admin rejected 403 ADMIN_ACCESS_REVOKED', async () => {
    const fakeDs: any = { query: async () => [{ status: 'blocked', is_platform_admin: true }] };
    const mw = new TenantMiddleware(jwt, fakeDs);
    let nextCalls = 0;
    const { res, captured } = makeRes();
    mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
      nextCalls += 1;
    });
    await settle();
    assert.equal(nextCalls, 0);
    assert.equal(captured.status, 403);
    assert.equal(captured.body?.code, 'ADMIN_ACCESS_REVOKED');
  });

  await test('6.3 Admin re-validation: demoted admin rejected 403', async () => {
    const fakeDs: any = { query: async () => [{ status: 'active', is_platform_admin: false }] };
    const mw = new TenantMiddleware(jwt, fakeDs);
    let nextCalls = 0;
    const { res, captured } = makeRes();
    mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
      nextCalls += 1;
    });
    await settle();
    assert.equal(nextCalls, 0);
    assert.equal(captured.status, 403);
  });

  await test('6.4 Admin re-validation: deleted user rejected 403', async () => {
    const fakeDs: any = { query: async () => [] };
    const mw = new TenantMiddleware(jwt, fakeDs);
    let nextCalls = 0;
    const { res, captured } = makeRes();
    mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
      nextCalls += 1;
    });
    await settle();
    assert.equal(nextCalls, 0);
    assert.equal(captured.status, 403);
  });

  await test('6.5 Admin re-validation: DB failure fails closed with 503', async () => {
    const fakeDs: any = { query: async () => { throw new Error('db down'); } };
    const mw = new TenantMiddleware(jwt, fakeDs);
    let nextCalls = 0;
    const { res, captured } = makeRes();
    mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
      nextCalls += 1;
    });
    await settle();
    assert.equal(nextCalls, 0);
    assert.equal(captured.status, 503);
    assert.equal(captured.body?.code, 'ADMIN_CHECK_UNAVAILABLE');
  });

  await test('6.6 Admin re-validation: healthy result cached (one DB query for two requests)', async () => {
    let queries = 0;
    const fakeDs: any = {
      query: async () => {
        queries += 1;
        return [{ status: 'active', is_platform_admin: true }];
      }
    };
    const mw = new TenantMiddleware(jwt, fakeDs);
    for (let i = 0; i < 2; i++) {
      const { res } = makeRes();
      let seenRole: string | undefined;
      mw.use(adminReq('/api/v1/admin/tenants'), res, () => {
        seenRole = getTenantContext()?.role;
      });
      await settle();
      assert.equal(seenRole, 'admin');
    }
    assert.equal(queries, 1);
  });

  await test('6.7 Admin re-validation: negative result cached (blocked stays blocked)', async () => {
    let queries = 0;
    const fakeDs: any = {
      query: async () => {
        queries += 1;
        return [{ status: 'blocked', is_platform_admin: true }];
      }
    };
    const mw = new TenantMiddleware(jwt, fakeDs);
    for (let i = 0; i < 2; i++) {
      const { res, captured } = makeRes();
      mw.use(adminReq('/api/v1/admin/tenants'), res, () => {});
      await settle();
      assert.equal(captured.status, 403);
    }
    assert.equal(queries, 1);
  });

  await test('6.8 Admin re-validation: non-UUID dev-admin subject passes through', async () => {
    let queries = 0;
    const fakeDs: any = {
      query: async () => {
        queries += 1;
        return [];
      }
    };
    const mw = new TenantMiddleware(jwt, fakeDs);
    const devToken = jwt.sign({ sub: 'admin-1', role: 'admin', is_platform_admin: true, typ: 'access' });
    const { res } = makeRes();
    let seenRole: string | undefined;
    mw.use(
      { originalUrl: '/api/v1/admin/tenants', headers: { authorization: `Bearer ${devToken}` } },
      res,
      () => {
        seenRole = getTenantContext()?.role;
      }
    );
    await settle();
    assert.equal(seenRole, 'admin');
    assert.equal(queries, 0);
  });

  // =========================================================================
  // SUMMARY
  // =========================================================================
  console.log('\n================================================================');
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  console.log(`TOTAL TESTS: ${total} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

void runChallengerVerification();
