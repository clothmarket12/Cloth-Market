// SYS2-TST-004: production-mode smoke for the two Vite consoles.
//
// The browser tiers (tier2/tier3) exercise web-dashboard and web-admin against
// Vite DEV servers, so prod-only behavior (minification, tree-shaken code,
// preview-server routing, production CSP) shipped unverified. This script
// serves each BUILT dist/ with `vite preview --strictPort` (the same static
// artifact shape a deploy uses) and proves, without the dev server:
//   (a) the preview server boots and serves the built index.html (module
//       script present);
//   (b) the production CSP is actually shipped (header: script-src 'self' with
//       no 'unsafe-inline');
//   (c) the React login screen renders in a real browser from the minified
//       bundle (dashboard: 'Sign in to your shop'; admin: 'Admin OTP + 2FA Sign In'
//       + the JWT/2FA button);
//   (d) at least one roundtrip against an ephemeral production-mode API.
//
// The Vite builds bake VITE_API_URL (default http://localhost:3000/api/v1)
// into the bundles, so the smoke API MUST own port 3000 — same contract as
// storefront-prod-smoke.ts. The script never kills a process it did not spawn.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import net from 'node:net';
import {
  createEphemeralDatabase,
  dropEphemeralDatabase,
  getRepoRoot,
  provisionE2ePlatformAdmin,
  E2E_PLATFORM_ADMIN_PHONE
} from '../harness/db.ts';
import { allocateDistinctPorts, buildCorsOrigins } from '../harness/ports.ts';
import {
  startApiServer,
  startConsoleProd,
  stopProcessTree,
  type RunningApiServer,
  type RunningServer
} from '../harness/servers.ts';

const API_PORT = 3000; // baked VITE_API_URL of the production console builds

function log(message: string): void {
  console.log(`[consoles-prod-smoke] ${message}`);
}

async function assertTcpPortFree(port: number, host = '127.0.0.1'): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => {
      reject(
        new Error(
          `Port ${port} on ${host} is already in use. The production console builds bake ` +
            `VITE_API_URL to http://localhost:3000/api/v1, so the smoke API must own port ${port}. ` +
            `Stop the conflicting process and retry (this script never kills it).`
        )
      );
    });
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

interface ConsoleProbe {
  label: string;
  server: RunningServer;
  assertLoginRendered: (page: Page) => Promise<void>;
}

async function assertBuiltShell(indexUrl: string): Promise<void> {
  const res = await fetch(indexUrl, { redirect: 'manual' });
  assert.equal(res.status, 200, `${indexUrl} must return 200, got HTTP ${res.status}`);
  const html = await res.text();
  assert.ok(
    /<script[^>]+type="module"[^>]+src="[^"]+\.js"/.test(html),
    `${indexUrl} must reference a built module script (production bundle)`
  );
  assert.ok(
    html.includes('http-equiv="Content-Security-Policy"'),
    `${indexUrl} must ship the injected production CSP meta tag`
  );

  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes("script-src 'self'"), `preview must serve production CSP, got: ${csp}`);
  assert.ok(
    !/script-src[^;]*'unsafe-inline'/.test(csp),
    `production CSP must not allow inline scripts, got: ${csp}`
  );
}

async function main(): Promise<void> {
  const repoRoot = getRepoRoot();
  for (const app of ['web-dashboard', 'web-admin']) {
    const indexHtml = `${repoRoot}/apps/${app}/dist/index.html`;
    if (!fs.existsSync(indexHtml)) {
      throw new Error(
        `Production console build not found at ${repoRoot}/apps/${app}/dist. ` +
          `Run "pnpm --filter @clothmarket/${app} build" first.`
      );
    }
  }
  log('production console builds present (dashboard + admin dist)');

  await assertTcpPortFree(API_PORT);

  if (!process.env.PG_SUPER_URL && !process.env.DATABASE_URL) {
    throw new Error(
      'PG_SUPER_URL (or DATABASE_URL) is required: the prod-mode API boots against an ' +
        'ephemeral migrated database, exactly like storefront-prod-smoke.ts.'
    );
  }

  const db = await createEphemeralDatabase('clothmarket_console_smoke');
  log(`ephemeral database ready: ${db.dbName}`);
  await provisionE2ePlatformAdmin(db.superUrl);

  // Allocate the preview ports first so the API CORS allowlist matches them.
  const [dashPort, adminPort] = await allocateDistinctPorts(2);

  const api: RunningApiServer = await startApiServer({
    port: API_PORT,
    databaseUrl: db.appUrl,
    pgSuperUrl: db.superUrl,
    nodeEnv: 'production',
    devAuthEnabled: false,
    corsOrigins: buildCorsOrigins([dashPort, adminPort]),
    extraEnv: {
      // Production runtime-env guards (runtime-env.ts / main.ts):
      // no TLS-terminating proxy in the smoke, no SMS delivery, and the
      // harness-provisioned admin listed explicitly (DB-001).
      TRUST_PROXY: 'false',
      SMS_REQUIRED: 'false',
      PLATFORM_ADMIN_PHONES: E2E_PLATFORM_ADMIN_PHONE
    }
  });
  log(`production-mode API ready at ${api.apiUrl} (port ${API_PORT} matches the baked API base)`);

  const consoleServers: RunningServer[] = [];
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    const dash = await startConsoleProd({ appDirName: 'web-dashboard', port: dashPort });
    consoleServers.push(dash);
    const admin = await startConsoleProd({ appDirName: 'web-admin', port: adminPort });
    consoleServers.push(admin);
    log(`dashboard preview ready at ${dash.url}`);
    log(`admin preview ready at ${admin.url}`);

    // (a)/(b) static production shell + CSP headers.
    await assertBuiltShell(`${dash.url}/`);
    await assertBuiltShell(`${admin.url}/`);
    log('built index.html + production CSP headers verified for both consoles');

    // (d) one API roundtrip against the ephemeral PRODUCTION-mode API.
    const health = await fetch(`${api.apiUrl}/health`);
    assert.equal(health.status, 200, `GET /health must return 200, got HTTP ${health.status}`);
    const plans = await fetch(`${api.apiUrl}/plans`);
    assert.equal(plans.status, 200, `GET /plans must return 200, got HTTP ${plans.status}`);
    const planList = (await plans.json()) as unknown[];
    assert.ok(Array.isArray(planList), 'GET /plans must return a JSON array');
    assert.ok(planList.length > 0, 'migrated database must seed at least one plan');
    log(`API roundtrip confirmed (health 200, ${planList.length} plans)`);

    // (c) real-browser login render from the minified bundles.
    browser = await chromium.launch({ headless: true });
    const probes: ConsoleProbe[] = [
      {
        label: 'web-dashboard',
        server: dash,
        assertLoginRendered: async (page) => {
          await page.getByRole('heading', { name: 'Sign in to your shop' }).waitFor({
            state: 'visible',
            timeout: 60_000
          });
        }
      },
      {
        label: 'web-admin',
        server: admin,
        assertLoginRendered: async (page) => {
          // SYS3-ADM-001 boot gate: the production bundle renders the
          // OTP+2FA login card directly (no shell heading / toggle pre-auth).
          await page.getByText('Admin OTP + 2FA Sign In').waitFor({
            state: 'visible',
            timeout: 60_000
          });
          await page.getByPlaceholder('Admin phone').waitFor({
            state: 'visible',
            timeout: 60_000
          });
        }
      }
    ];

    for (const probe of probes) {
      const page = await browser.newPage();
      try {
        await page.goto(`${probe.server.url}/`, {
          waitUntil: 'domcontentloaded',
          timeout: 90_000
        });
        await probe.assertLoginRendered(page);
        log(`${probe.label}: login screen rendered from the production bundle`);
      } catch (err) {
        const logs = probe.server.getLogs();
        console.error(`[consoles-prod-smoke] ${probe.label} preview stdout:\n${logs.stdout}`);
        console.error(`[consoles-prod-smoke] ${probe.label} preview stderr:\n${logs.stderr}`);
        throw err;
      } finally {
        await page.close().catch(() => {});
      }
    }

    log('PASS: production console smoke complete (dists serve, CSP, login render, API roundtrip)');
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const server of consoleServers) {
      await stopProcessTree(server.child).catch(() => {});
    }
    if (consoleServers.length > 0) log('console preview servers stopped');
    await api.stop().catch(() => {});
    log('API stopped');
    await dropEphemeralDatabase(db.dbName).catch(() => {});
    log(`ephemeral database dropped: ${db.dbName}`);
  }
}

try {
  await main();
} catch (err) {
  console.error(
    '[consoles-prod-smoke] FAIL:',
    err instanceof Error ? err.message : String(err)
  );
  if (err instanceof Error && err.stack) console.error(err.stack);
  process.exit(1);
}
