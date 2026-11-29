import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApprovedShop, uniquePhone, uniqueSku, uniqueSlug } from '../fixtures/builders.ts';
import { ApiClient, expectProblem, parseSafeResponse, parseSafeText } from './api-client.ts';
import {
  buildStorefrontOtpPurpose,
  clearAdminLoginCache,
  generateTotp,
  loginAdmin,
  loginCustomerStorefront
} from './auth.ts';
import { buildMigrateCommand, normalizePhoneLocal, redactUrlCredentials } from './db.ts';
import { allocateDistinctPorts, allocateFreePort, buildCorsOrigins, buildLocalUrl } from './ports.ts';
import {
  buildApiChildEnv,
  buildApiServerUrls,
  buildWebServerUrlsAndEnv,
  DEFAULT_API_TIMEOUT_MS,
  DEFAULT_WEB_TIMEOUT_MS,
  normalizeLoopbackUrl
} from './servers.ts';
import { computeWebhookSignature, startWebhookSink, type WebhookSink } from './webhook-sink.ts';
import playwrightConfig from '../playwright.config.ts';
import globalSetup, { shouldStartWebServers } from '../global-setup.ts';
import globalTeardown from '../global-teardown.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// qa-06: spec files under tests/e2e relative to the config testDir '.',
// slash-normalized because Playwright matches testMatch against the same
// relative, forward-slash form on every platform.
function collectSpecFiles(): string[] {
  const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return fs
    .readdirSync(e2eDir, { recursive: true, encoding: 'utf8' })
    .filter((f) => typeof f === 'string' && f.endsWith('.spec.ts'))
    .map((f) => f.replace(/\\/g, '/'));
}

describe('R4 dynamic free-port allocator (ports.ts)', () => {
  const openServers: net.Server[] = [];

  afterEach(async () => {
    await Promise.all(
      openServers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          })
      )
    );
  });

  it('allocates a usable ephemeral TCP port and allows binding it', async () => {
    const port = await allocateFreePort('127.0.0.1');
    assert.equal(Number.isInteger(port) && port > 0 && port <= 65535, true);

    const server = net.createServer();
    openServers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
  });

  it('allocates distinct free ports even when other ports are actively occupied', async () => {
    const occupiedPorts: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const srv = net.createServer();
      openServers.push(srv);
      const port = await new Promise<number>((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          assert.ok(addr && typeof addr !== 'string');
          resolve(addr.port);
        });
      });
      occupiedPorts.push(port);
    }

    const allocated = await allocateDistinctPorts(4, '127.0.0.1');
    assert.equal(allocated.length, 4);
    assert.equal(new Set(allocated).size, 4);
    for (const port of allocated) {
      assert.equal(occupiedPorts.includes(port), false);
    }
  });

  it('handles zero and rejects negative port counts', async () => {
    assert.deepEqual(await allocateDistinctPorts(0), []);
    await assert.rejects(() => allocateDistinctPorts(-1), RangeError);
  });

  it('builds local URLs and CORS origin lists cleanly', () => {
    assert.equal(buildLocalUrl(4123, 'api/v1'), 'http://localhost:4123/api/v1');
    assert.equal(buildCorsOrigins([4001, 4002]), 'http://localhost:4001,http://127.0.0.1:4001,http://localhost:4002,http://127.0.0.1:4002');
  });
});

describe('RFC 6238 TOTP generator (auth.ts)', () => {
  // Official RFC 6238 Appendix B SHA-1 test secret ("12345678901234567890")
  const RFC_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

  it('matches RFC 6238 SHA-1 test vectors (6-digit and 8-digit)', () => {
    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 59_000, 8), '94287082');
    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 59_000, 6), '287082');

    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_111_111_109_000, 8), '07081804');
    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_111_111_109_000, 6), '081804');

    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_111_111_111_000, 8), '14050471');
    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_111_111_111_000, 6), '050471');

    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_234_567_890_000, 8), '89005924');
    assert.equal(generateTotp(RFC_SECRET_BASE32, 0, 1_234_567_890_000, 6), '005924');
  });

  it('applies 30-second stepOffset accurately', () => {
    const t0 = generateTotp(RFC_SECRET_BASE32, 0, 1_111_111_109_000, 6);
    const tNext = generateTotp(RFC_SECRET_BASE32, 1, 1_111_111_079_000, 6);
    assert.equal(tNext, t0);
  });
});

describe('Safe HTTP parsing & RFC 7807 ProblemDetails assertions (api-client.ts)', () => {
  it('validates RFC 7807 ProblemDetails JSON payloads', async () => {
    const problem = {
      type: 'urn:clothmarket:error:pin_required',
      title: 'Forbidden',
      status: 403,
      detail: 'Manager PIN required for discount above 20%',
      instance: '/api/v1/pos/carts/123/discount',
      code: 'PIN_REQUIRED',
      message: 'Manager PIN required for discount above 20%',
      threshold_percent: 20
    };
    const response = new Response(JSON.stringify(problem), {
      status: 403,
      headers: { 'Content-Type': 'application/problem+json' }
    });
    const parsed = await parseSafeResponse(response);
    const validated = expectProblem(parsed, 403, 'PIN_REQUIRED');
    assert.equal(validated.threshold_percent, 20);

    assert.throws(() => expectProblem(parsed, 403, 'OTHER_CODE'));
    assert.throws(() => expectProblem(parsed, 401, 'PIN_REQUIRED'));
  });

  it('handles HTML 502 Bad Gateway and malformed JSON without crashing', async () => {
    const htmlRes = new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
    const parsedHtml = await parseSafeResponse(htmlRes);
    assert.equal(parsedHtml.status, 502);
    assert.equal(parsedHtml.ok, false);
    assert.equal(parsedHtml.isJson, false);
    assert.match(parsedHtml.rawText, /502 Bad Gateway/);
    assert.throws(() => expectProblem(parsedHtml, 502));

    const brokenJson = parseSafeText(500, { 'Content-Type': 'application/json' }, '{"broken": ');
    assert.equal(brokenJson.isJson, false);
    assert.ok(brokenJson.parseError);
  });
});

describe('DB helpers & fixture builders (db.ts, builders.ts)', () => {
  it('normalizes Pakistani phone variants and redacts DB credentials', () => {
    assert.equal(normalizePhoneLocal('+923001234567'), '03001234567');
    assert.equal(normalizePhoneLocal('00923001234567'), '03001234567');
    assert.equal(normalizePhoneLocal('923001234567'), '03001234567');
    assert.equal(normalizePhoneLocal('300-1234567'), '03001234567');

    const redacted = redactUrlCredentials('postgres://clothmarket:supersecret@localhost:5432/clothmarket_e2e_1');
    assert.equal(redacted.includes('supersecret'), false);
    assert.equal(redacted.includes('clothmarket_e2e_1'), true);
  });

  it('generates unique valid phones, slugs, and SKUs', () => {
    const phones = new Set<string>();
    const slugs = new Set<string>();
    const skus = new Set<string>();

    for (let i = 0; i < 100; i += 1) {
      const phone = uniquePhone('0300');
      assert.match(phone, /^0300\d{7}$/);
      phones.add(phone);

      const slug = uniqueSlug('Very Long Shop Name With Spaces & Symbols!!!');
      assert.match(slug, /^[a-z0-9-]{3,30}$/);
      slugs.add(slug);

      const sku = uniqueSku('kurta');
      assert.match(sku, /^KURTA-/);
      skus.add(sku);
    }

    assert.equal(phones.size, 100);
    assert.equal(slugs.size, 100);
    assert.equal(skus.size, 100);
  });
});

describe('Local webhook sink (webhook-sink.ts)', () => {
  let sink: WebhookSink | undefined;

  afterEach(async () => {
    if (sink) {
      await sink.close();
      sink = undefined;
    }
  });

  it('captures live requests, verifies HMAC signatures, and toggles 500 -> 200', async () => {
    sink = await startWebhookSink(500);
    const secret = 'e2e_webhook_secret_123';

    const failPayload = JSON.stringify({ event: 'order.created', id: 1 });
    const failSig = computeWebhookSignature(failPayload, secret);
    const res1 = await fetch(sink.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CM-Event': 'order.created',
        'X-CM-Signature': failSig
      },
      body: failPayload
    });
    assert.equal(res1.status, 500);

    sink.setResponse(200, JSON.stringify({ ok: true }));
    const okPayload = JSON.stringify({ event: 'order.created', id: 2 });
    const okSig = computeWebhookSignature(okPayload, secret);
    const res2 = await fetch(sink.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CM-Event': 'order.created',
        'X-CM-Signature': okSig
      },
      body: okPayload
    });
    assert.equal(res2.status, 200);

    const captured = await sink.waitForRequests(2, 2000);
    assert.equal(captured.length, 2);
    assert.equal(sink.verifySignature(captured[0], secret), true);
    assert.equal(sink.verifySignature(captured[1], secret), true);
    assert.equal(sink.verifySignature(captured[1], 'wrong_secret'), false);
    assert.deepEqual(captured[1].jsonBody, { event: 'order.created', id: 2 });
  });
});

describe('Playwright configuration & lifecycle hooks', () => {
  it('defines tier1..tier4 projects and every project matches at least one spec file (qa-06)', () => {
    const projects = playwrightConfig.projects ?? [];
    const projectNames = projects.map((p) => p.name);
    assert.deepEqual(projectNames, ['tier1', 'tier2', 'tier3', 'tier4']);
    assert.equal(playwrightConfig.workers, 1);
    assert.equal(playwrightConfig.fullyParallel, false);
    assert.equal(playwrightConfig.timeout, 90_000);
    assert.equal(typeof globalSetup, 'function');
    assert.equal(typeof globalTeardown, 'function');

    const specFiles = collectSpecFiles();
    for (const project of projects) {
      assert.ok(project.testMatch instanceof RegExp, `${project.name}: testMatch must be a RegExp`);
      const matches = specFiles.filter((f) => (project.testMatch as RegExp).test(f));
      assert.ok(
        matches.length > 0,
        `qa-06: project '${project.name}' matches zero spec files under tests/e2e`
      );
    }

    for (const name of ['tier2', 'tier3', 'tier4']) {
      const project = projects.find((p) => p.name === name);
      const exePath = project?.use?.launchOptions?.executablePath;
      if (exePath) {
        assert.equal(fs.existsSync(exePath), true, `Detected Chromium path does not exist: ${exePath}`);
      }
    }
  });

  it('starts web servers for tier2/tier3/tier4 browser tiers but not tier1', () => {
    const config = {
      projects: [{ name: 'tier1' }, { name: 'tier2' }, { name: 'tier3' }, { name: 'tier4' }]
    };

    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier1'], { E2E_WITH_WEB: '1' }),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier4'], { E2E_WITH_WEB: '0' }),
      false
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier4'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project', 'tier4'], {}),
      true
    );
    // qa-06: the dashboard and admin browser suites need the web servers too.
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier2'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier3'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', '--project=tier1'], {}),
      false
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 'tier4/t4-01-storefront.spec.ts'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 't4-02-dashboard.spec.ts'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 't2-dashboard.spec.ts'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 'tier3/t3-admin.spec.ts'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 'a01-auth-rbac.spec.ts'], {}),
      false
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 'b01-pos.spec.ts'], {}),
      false
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test', 'tier1/a01-auth-rbac.spec.ts'], {}),
      false
    );
    assert.equal(
      shouldStartWebServers(config, ['node', 'cli.js', 'test'], {}),
      true
    );
    assert.equal(
      shouldStartWebServers({ projects: [{ name: 'tier1' }] }, ['node', 'cli.js', 'test'], {}),
      false
    );
  });
});

describe('Server env, host consistency, timeouts & DB migrate command (servers.ts, db.ts)', () => {
  it('preserves empty-string DATABASE_URL and PG_SUPER_URL and defaults DEV_AUTH_ENABLED by NODE_ENV', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      DATABASE_URL: 'postgres://postgres:secret@localhost:5432/clothmarket',
      PG_SUPER_URL: 'postgres://postgres:secret@localhost:5432/clothmarket'
    };

    const noDbEnv = buildApiChildEnv(4100, { databaseUrl: '', pgSuperUrl: '' }, baseEnv);
    assert.equal(Object.hasOwn(noDbEnv, 'DATABASE_URL'), true);
    assert.equal(noDbEnv.DATABASE_URL, '');
    assert.equal(Object.hasOwn(noDbEnv, 'PG_SUPER_URL'), true);
    assert.equal(noDbEnv.PG_SUPER_URL, '');
    assert.equal(noDbEnv.NODE_ENV, 'development');
    assert.equal(noDbEnv.DEV_AUTH_ENABLED, 'true');
    assert.match(noDbEnv.CORS_ORIGINS ?? '', /127\.0\.0\.1:3001/);
    assert.match(noDbEnv.CORS_ORIGINS ?? '', /localhost:3001/);

    const prodEnv = buildApiChildEnv(4101, { nodeEnv: 'production' }, baseEnv);
    assert.equal(prodEnv.NODE_ENV, 'production');
    assert.equal(prodEnv.DEV_AUTH_ENABLED, 'false');

    const prodOverrideEnv = buildApiChildEnv(
      4102,
      { nodeEnv: 'production', devAuthEnabled: true },
      baseEnv
    );
    assert.equal(prodOverrideEnv.DEV_AUTH_ENABLED, 'true');
  });

  it('uses >= 60s API boot timeout and consistent 127.0.0.1 URLs across API and web servers', () => {
    assert.equal(DEFAULT_API_TIMEOUT_MS >= 60_000, true);
    assert.equal(DEFAULT_WEB_TIMEOUT_MS >= 90_000, true);

    assert.equal(buildLocalUrl(4123, 'api/v1', '127.0.0.1'), 'http://127.0.0.1:4123/api/v1');
    assert.equal(normalizeLoopbackUrl('http://localhost:4123/api/v1'), 'http://127.0.0.1:4123/api/v1');

    const apiUrls = buildApiServerUrls(4123);
    assert.equal(apiUrls.url, 'http://127.0.0.1:4123');
    assert.equal(apiUrls.apiUrl, 'http://127.0.0.1:4123/api/v1');
    assert.equal(apiUrls.healthUrl, 'http://127.0.0.1:4123/api/v1/health');

    const web = buildWebServerUrlsAndEnv({
      apiUrl: 'http://localhost:4123/api/v1',
      storePort: 4124,
      dashPort: 4125,
      adminPort: 4126
    });
    assert.equal(web.apiUrl, 'http://127.0.0.1:4123/api/v1');
    // The storefront deliberately serves on localhost: Next's proxy rewrites
    // 127.0.0.1 -> localhost, which would mismatch the BFF sameOrigin CSRF
    // check (Origin vs Host) and 403 mutating BFF routes.
    assert.equal(web.storeUrl, 'http://localhost:4124');
    assert.equal(web.dashUrl, 'http://127.0.0.1:4125');
    assert.equal(web.adminUrl, 'http://127.0.0.1:4126');
    assert.equal(web.storeEnv.NEXT_PUBLIC_API_BASE, 'http://127.0.0.1:4123/api/v1');
    assert.equal(web.storeEnv.NEXT_PUBLIC_API_URL, 'http://127.0.0.1:4123/api/v1');
    assert.equal(web.storeEnv.NEXT_PUBLIC_SITE_URL, 'http://localhost:4124');
    assert.equal(web.dashEnv.VITE_API_URL, 'http://127.0.0.1:4123/api/v1');
    assert.equal(web.adminEnv.VITE_API_URL, 'http://127.0.0.1:4123/api/v1');
    assert.equal(web.adminEnv.VITE_DASHBOARD_URL, 'http://127.0.0.1:4125');
  });

  it('omits --dir from pnpm migrate fallback so paths with spaces do not split on Windows', () => {
    const fallback = buildMigrateCommand('e:\\My Apps and websites\\ClothMarket', false);
    assert.equal(fallback.command, 'pnpm');
    assert.deepEqual(fallback.args, ['exec', 'ts-node', 'scripts/migrate.ts', '--super']);
    assert.equal(fallback.args.includes('--dir'), false);
  });
});

describe('Admin login caching, pre-auth adminClient, and storefront OTP purpose (auth.ts, builders.ts)', () => {
  let stubServer: http.Server | undefined;

  afterEach(async () => {
    clearAdminLoginCache();
    if (stubServer) {
      await new Promise<void>((resolve) => stubServer!.close(() => resolve()));
      stubServer = undefined;
    }
  });

  it('formats storefront customer OTP purpose with customer:<tenantId>', () => {
    assert.equal(
      buildStorefrontOtpPurpose('11111111-2222-3333-4444-555555555555'),
      'customer:11111111-2222-3333-4444-555555555555'
    );
  });

  it('caches loginAdmin per baseUrl, supports forceFresh, and lets createApprovedShop reuse adminClient', async () => {
    const otpRequestPhones: string[] = [];
    const verifyTotpValues: string[] = [];
    const approvedIds: string[] = [];

    stubServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        res.setHeader('Content-Type', 'application/json');

        if (req.url === '/api/v1/auth/otp/request') {
          otpRequestPhones.push(String(parsed.phone));
          res.statusCode = 201;
          res.end(JSON.stringify({ expiresIn: 300, devCode: '123456' }));
          return;
        }
        if (req.url === '/api/v1/auth/otp/verify') {
          const phone = String(parsed.phone);
          const isAdmin = phone === '+923000000000';
          if (typeof parsed.totp === 'string') verifyTotpValues.push(parsed.totp);
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              access_token: isAdmin ? `admin-token-${otpRequestPhones.length}` : 'owner-token-1',
              refresh_token: 'refresh-1',
              user: {
                id: isAdmin ? 'admin-1' : 'owner-1',
                phone,
                name: isAdmin ? 'Admin' : 'Owner',
                role: isAdmin ? 'admin' : 'owner',
                is_platform_admin: isAdmin
              }
            })
          );
          return;
        }
        if (req.url === '/api/v1/shops/register') {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              tenant_id: 'shop-uuid-1',
              slug: parsed.slug,
              name: parsed.name,
              status: 'pending'
            })
          );
          return;
        }
        if (req.url === '/api/v1/admin/shops/shop-uuid-1/approve') {
          assert.equal(req.headers.authorization, 'Bearer preauth-admin-token');
          approvedIds.push('shop-uuid-1');
          res.statusCode = 201;
          res.end(JSON.stringify({ status: 'approved' }));
          return;
        }
        if (req.url === '/api/v1/storefront/otp/request') {
          res.statusCode = 201;
          res.end(JSON.stringify({ expires_in: 300, dev_code: '654321' }));
          return;
        }
        if (req.url === '/api/v1/storefront/otp/verify') {
          res.statusCode = 201;
          res.end(
            JSON.stringify({
              access_token: 'cust-token-1',
              user: { id: 'cust-1', phone: parsed.phone }
            })
          );
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'Not found' }));
      });
    });

    await new Promise<void>((resolve) => stubServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = stubServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const client = new ApiClient(`http://127.0.0.1:${addr.port}/api/v1`);

    const first = await loginAdmin(client);
    const second = await loginAdmin(client);
    assert.equal(first.accessToken, second.accessToken);
    assert.equal(otpRequestPhones.filter((p) => p === '+923000000000').length, 1);

    const fresh = await loginAdmin(client, { forceFresh: true });
    assert.notEqual(fresh.accessToken, first.accessToken);
    assert.equal(otpRequestPhones.filter((p) => p === '+923000000000').length, 2);

    const preauthAdmin = client.withToken('preauth-admin-token');
    const shop = await createApprovedShop(client, { adminClient: preauthAdmin });
    assert.equal(shop.shopId, 'shop-uuid-1');
    assert.deepEqual(approvedIds, ['shop-uuid-1']);
    // Admin OTP count stayed at 2 (no extra admin OTP request for createApprovedShop)
    assert.equal(otpRequestPhones.filter((p) => p === '+923000000000').length, 2);
    // DB-001: the default platform-admin login now sends a 6-digit TOTP
    // (first + forceFresh logins).
    assert.equal(verifyTotpValues.length, 2);
    assert.ok(verifyTotpValues.every((c) => /^\d{6}$/.test(c)));

    const customer = await loginCustomerStorefront(client, {
      slug: shop.slug,
      phone: '03009998877',
      tenantId: shop.shopId
    });
    assert.equal(customer.accessToken, 'cust-token-1');
  });
});

