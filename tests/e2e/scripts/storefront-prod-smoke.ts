// qa-14 (6.15): production-mode storefront smoke, run with plain Node
// (`node scripts/storefront-prod-smoke.ts`, Node >= 22.18 type-stripping).
//
// Boots the built API and the storefront PRODUCTION server (`next start`)
// against a fresh ephemeral database and proves, without a browser:
//   (a) GET / and GET /s/<slug> return 200 with server-rendered shop HTML;
//   (b) a second GET of the shop page is served from the ISR cache
//       (x-nextjs-cache: HIT, falling back to a present age header);
//   (c) the ISR revalidate cycle (revalidate = 60): a product renamed via
//       the API is NOT visible on an immediate GET (stale HIT), then appears
//       within ~90s of polling;
//   (d) clean teardown of every spawned process and the ephemeral database.
//
// The production build bakes lib/api.ts API_BASE (default
// http://localhost:3000/api/v1) into .next, so the smoke API MUST own port
// 3000. The script fails fast (never kills anything) if that port is taken.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createApprovedShop, createProductWithVariant, uniqueSlug } from '../fixtures/builders.ts';
import { ApiClient } from '../harness/api-client.ts';
import {
  createEphemeralDatabase,
  dropEphemeralDatabase,
  getRepoRoot,
  provisionE2ePlatformAdmin
} from '../harness/db.ts';
import {
  startApiServer,
  startStorefrontProd,
  stopProcessTree,
  type RunningApiServer,
  type RunningServer
} from '../harness/servers.ts';

const API_PORT = 3000; // baked API_BASE of the production storefront build
const ISR_POLL_INTERVAL_MS = 2_000;
const ISR_POLL_BUDGET_MS = 90_000;

function log(message: string): void {
  console.log(`[prod-smoke] ${message}`);
}

/**
 * Fails fast with a clear message when the smoke API port is already taken
 * (e.g. a live API on 3000). The smoke must own the baked API_BASE port or
 * it would silently test the wrong server — and must never kill the process
 * holding it.
 */
async function assertTcpPortFree(port: number, host = '127.0.0.1'): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => {
      reject(
        new Error(
          `Port ${port} on ${host} is already in use. The production storefront build bakes ` +
            `API_BASE to http://localhost:3000/api/v1, so the smoke API must own port ${port}. ` +
            `Stop the conflicting process and retry (this script never kills it).`
        )
      );
    });
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

async function main(): Promise<void> {
  const repoRoot = getRepoRoot();
  const storeDir = path.join(repoRoot, 'apps', 'web-storefront');
  const buildIdPath = path.join(storeDir, '.next', 'BUILD_ID');
  assert.ok(
    fs.existsSync(buildIdPath),
    `Storefront production build not found at ${path.join(storeDir, '.next')}. ` +
      `Run "pnpm --filter @clothmarket/web-storefront build" first.`
  );
  log(`production build present (${buildIdPath})`);

  await assertTcpPortFree(API_PORT);

  const db = await createEphemeralDatabase();
  log(`ephemeral database ready: ${db.dbName}`);
  // Idempotent (ON CONFLICT upsert); createEphemeralDatabase already
  // provisions the account, but re-asserting here keeps the smoke's
  // preconditions explicit.
  await provisionE2ePlatformAdmin(db.superUrl);

  const api: RunningApiServer = await startApiServer({
    port: API_PORT,
    databaseUrl: db.appUrl,
    pgSuperUrl: db.superUrl,
    nodeEnv: 'development',
    devAuthEnabled: true
  });
  log(`API ready at ${api.apiUrl} (port ${API_PORT} matches the baked API_BASE)`);

  let store: RunningServer | undefined;
  try {
    // Seed content BEFORE the storefront boots so the very first render is
    // complete (homepage directory + shop page catalog).
    const baseClient = new ApiClient(api.apiUrl);
    const shop = await createApprovedShop(baseClient, {
      slug: uniqueSlug('prodsmoke'),
      superUrl: db.superUrl
    });
    const marker = randomBytes(4).toString('hex');
    const oldName = `ISR Smoke Kurta ${marker} (v1)`;
    const newName = `ISR Smoke Kurta ${marker} (v2)`;
    const product = await createProductWithVariant(shop.ownerClient, { name: oldName });
    log(`seeded approved shop '${shop.slug}' with product '${oldName}'`);

    store = await startStorefrontProd({ apiUrl: api.apiUrl });
    log(`storefront (next start) ready at ${store.url}`);

    // (a) SSR: both routes serve 200 HTML with real shop content.
    const homeRes = await fetch(`${store.url}/`, { redirect: 'manual' });
    assert.equal(
      homeRes.status,
      200,
      `GET / must return 200 (proxy rewrites to /en), got HTTP ${homeRes.status}`
    );
    const homeHtml = await homeRes.text();
    assert.ok(
      homeHtml.includes(shop.name),
      `homepage SSR HTML must contain the seeded shop name '${shop.name}'`
    );

    const shopUrl = `${store.url}/s/${shop.slug}`;
    const firstRes = await fetch(shopUrl, { redirect: 'manual' });
    assert.equal(
      firstRes.status,
      200,
      `GET /s/${shop.slug} must return 200, got HTTP ${firstRes.status}`
    );
    const firstHtml = await firstRes.text();
    assert.ok(
      firstHtml.includes(shop.name),
      `shop page SSR HTML must contain the shop name '${shop.name}'`
    );
    assert.ok(
      firstHtml.includes(oldName),
      `shop page SSR HTML must contain the seeded product '${oldName}'`
    );

    // (b) ISR cache: the second GET is served from the incremental cache.
    const secondRes = await fetch(shopUrl, { redirect: 'manual' });
    assert.equal(secondRes.status, 200, `second shop-page GET must return 200`);
    const secondHtml = await secondRes.text();
    assert.ok(secondHtml.includes(oldName), 'cached shop page must still show the product');
    const cacheStatus = secondRes.headers.get('x-nextjs-cache');
    const ageHeader = secondRes.headers.get('age');
    assert.ok(
      cacheStatus === 'HIT' || ageHeader !== null,
      `expected x-nextjs-cache: HIT (or an age header) on the second shop-page GET, got ` +
        `x-nextjs-cache=${cacheStatus ?? 'missing'}, age=${ageHeader ?? 'missing'}`
    );
    log(`ISR cache confirmed (x-nextjs-cache=${cacheStatus ?? 'missing'}, age=${ageHeader ?? 'missing'})`);

    // (c) ISR revalidate cycle (revalidate = 60): rename via the API, the
    // immediate GET must still serve the OLD name from cache, and the NEW
    // name must appear within the poll budget.
    const renameRes = await shop.ownerClient.patch(`/products/${product.id}`, { name: newName });
    assert.equal(
      renameRes.status,
      200,
      `product rename failed: HTTP ${renameRes.status} ${renameRes.rawText}`
    );
    log(`renamed product via API: '${newName}'`);

    const staleRes = await fetch(shopUrl, { redirect: 'manual' });
    assert.equal(staleRes.status, 200, 'immediate GET after rename must return 200');
    const staleHtml = await staleRes.text();
    assert.ok(
      staleHtml.includes(oldName) && !staleHtml.includes(newName),
      'immediate GET after rename must still show the OLD name (stale HIT within the 60s window)'
    );
    log('stale HIT confirmed: immediate GET still shows the old name');

    const deadline = Date.now() + ISR_POLL_BUDGET_MS;
    let sawNewName = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, ISR_POLL_INTERVAL_MS));
      const pollRes = await fetch(shopUrl, { redirect: 'manual' });
      assert.equal(pollRes.status, 200, `poll GET must return 200, got HTTP ${pollRes.status}`);
      const pollHtml = await pollRes.text();
      if (pollHtml.includes(newName)) {
        sawNewName = true;
        break;
      }
    }
    assert.ok(
      sawNewName,
      `after revalidate=60 the shop page must serve the NEW product name within ` +
        `${ISR_POLL_BUDGET_MS / 1000}s of polling (${ISR_POLL_INTERVAL_MS / 1000}s interval)`
    );
    log(`ISR revalidation confirmed: '${newName}' is served after ~60s`);

    log('PASS: production storefront smoke complete (SSR, ISR HIT, 60s revalidation)');
  } finally {
    // (d) teardown: stop the spawned process trees first, then drop the
    // ephemeral database (terminates any lingering connections).
    if (store) {
      await stopProcessTree(store.child).catch(() => {});
      log('storefront stopped');
    }
    await api.stop().catch(() => {});
    log('API stopped');
    await dropEphemeralDatabase(db.dbName).catch(() => {});
    log(`ephemeral database dropped: ${db.dbName}`);
  }
}

try {
  await main();
} catch (err) {
  console.error('[prod-smoke] FAIL:', err instanceof Error ? err.message : String(err));
  if (err instanceof Error && err.stack) console.error(err.stack);
  process.exit(1);
}
