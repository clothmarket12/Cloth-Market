// qa-16 (6.16): true concurrency verification against the LIVE API + Postgres
// (runs in the e2e job, wired after test:challenger):
//
//   a) Oversell: seed variant stock S=5, fire N=12 parallel checkouts
//      (POS first, then storefront after a restock). Exactly 5 succeed with
//      distinct order numbers, 7 get 409 STOCK_INSUFFICIENT, final stock 0,
//      and the stock ledger records exactly the 5 sale movements.
//   b) Concurrent idempotency: the same idempotency key fired K=6 times in
//      parallel -> exactly one order row, no duplicate stock deduction, and
//      every receipt (winner + sequential replays) byte-identical.
//   c) Webhook retry/backoff: an endpoint that 500s the first M=2 attempts
//      eventually succeeds with attempts counting FAILURES only and
//      monotonically growing next_attempt_at gaps (5s * 2^attempts capped at
//      10min); an always-500 endpoint terminates at MAX_ATTEMPTS=8 with
//      status 'failed'. The always-500 backoff is clock-compressed by
//      fast-forwarding next_attempt_at after each observed retry (the
//      system's computed delays are still asserted) — otherwise the full
//      schedule would take ~10 minutes.
//
// SAFETY: runs against a dedicated scratch tenant (E2E_TENANT_NS, default
// '-conc', disjoint from the e2e suite namespaces) and deletes its rows at
// the end. Same database guard as the e2e suite: the DB name must match
// _e2e/_test or E2E_ALLOW_LOCAL_DB=1 must be set.

import * as assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { Client, QueryResultRow } from 'pg';
import { createChecker } from './lib/check';

// qa-16 deviation note: the design pointed at tests/e2e/harness/webhook-sink,
// but that package is ESM-typed ("type": "module") and cannot be required
// from the API's CommonJS ts-node scripts (ts-node raises ERR_REQUIRE_ESM
// even with moduleTypes overrides). This minimal local sink keeps the
// harness's exact semantics — status toggling, request capture,
// waitForRequests polling — for the retry/backoff checks below.
interface CapturedRequest {
  receivedAt: number;
}

interface LocalWebhookSink {
  url: string;
  setResponse: (statusCode: number) => void;
  getRequests: () => CapturedRequest[];
  waitForRequests: (count: number, timeoutMs: number) => Promise<CapturedRequest[]>;
  close: () => Promise<void>;
}

function startLocalWebhookSink(initialStatus: number): Promise<LocalWebhookSink> {
  const http = require('node:http') as typeof import('node:http');
  let responseStatus = initialStatus;
  const requests: CapturedRequest[] = [];
  const waiters: { count: number; resolve: (reqs: CapturedRequest[]) => void }[] = [];
  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (requests.length >= waiters[i].count) {
        waiters[i].resolve([...requests]);
        waiters.splice(i, 1);
      }
    }
  };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests.push({ receivedAt: Date.now() });
      res.writeHead(responseStatus, { 'Content-Type': 'application/json' });
      res.end(responseStatus >= 200 && responseStatus < 300 ? '{"received":true}' : '{"error":"boom"}');
      notify();
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: 'http://127.0.0.1:' + addr.port + '/hook',
        setResponse: (statusCode: number) => {
          responseStatus = statusCode;
        },
        getRequests: () => [...requests],
        waitForRequests: (count: number, timeoutMs: number) => {
          if (requests.length >= count) return Promise.resolve([...requests]);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === res);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error('timeout waiting for ' + count + ' webhook request(s)'));
            }, timeoutMs);
            waiters.push({
              count,
              resolve: (reqs) => {
                clearTimeout(timer);
                res(reqs);
              }
            });
          });
        },
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          })
      });
    });
  });
}

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const BASE = process.env.E2E_BASE ?? 'http://localhost:3000/api/v1';

const rawDbUrl = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawDbUrl) {
  console.error('test:concurrency requires an explicit DATABASE_URL (or E2E_DATABASE_URL) — refusing to run with a hardcoded default.');
  process.exit(2);
}
{
  let dbName = '';
  try {
    dbName = new URL(rawDbUrl).pathname.replace(/^\//, '');
  } catch {
    /* fall through */
  }
  const safeName = /(_e2e|_test|e2e|test)$/i.test(dbName) || process.env.E2E_ALLOW_LOCAL_DB === '1';
  if (!safeName) {
    console.error(
      `Concurrency suite refuses database "${dbName}": the name must match _e2e/_test, or set E2E_ALLOW_LOCAL_DB=1 to explicitly allow a local development database.`
    );
    process.exit(2);
  }
}
const DATABASE_URL = rawDbUrl;
const SUPER_URL = process.env.PG_SUPER_URL;

// Dedicated namespace (qa-10 pattern): disjoint tenant ids/slug from the e2e
// suite, so this spec can run alongside shards without cross-pollution.
const TENANT_NS = process.env.E2E_TENANT_NS ?? '-conc';
const NS_SUFFIX = TENANT_NS ? createHash('sha256').update(TENANT_NS).digest('hex').slice(0, 12) : '';
const TENANT = '77777777-7777-4777-8777-' + (NS_SUFFIX || '777777777777');
const TENANT_SLUG = 'conc-shop' + TENANT_NS;

const DEV_HEADERS = { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': 'conc-owner', 'X-Dev-Role': 'owner' };

// --- request + DB helpers ---

async function api(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...DEV_HEADERS,
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, json };
}

async function pg(sql: string, params: unknown[] = []): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

async function pgRows<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    const res = await client.query<T>(sql, params);
    return res.rows;
  } finally {
    await client.end();
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timeout waiting for ' + label);
    await sleep(400);
  }
}

// --- provisioning + cleanup ---

async function ensureTenant(): Promise<void> {
  await pg(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Concurrency Scratch Shop', 'approved') ON CONFLICT (id) DO NOTHING",
    [TENANT, TENANT_SLUG]
  );
}

async function cleanupTenant(): Promise<void> {
  // tenants has no ON DELETE CASCADE (migration 001) — drop child rows first,
  // in dependency order; each table guarded because schema drift must never
  // turn cleanup into a suite failure.
  for (const table of [
    'checkout_idempotency',
    'stock_movements',
    'tenant_sequences',
    'pos_carts',
    'return_requests',
    'order_items',
    'payments',
    'invoices',
    'orders',
    'webhook_endpoints',
    'notifications',
    'outbox_events',
    'audit_log',
    'audit_pending',
    'loyalty_ledger',
    'customers',
    'barcodes',
    'variants',
    'products'
  ]) {
    try {
      await pg('DELETE FROM ' + table + ' WHERE tenant_id = $1::uuid', [TENANT]);
    } catch {
      /* table may not carry tenant_id in every schema revision — skip */
    }
  }
  await pg('DELETE FROM tenants WHERE id = $1::uuid', [TENANT]);
}

async function createVariant(stock: number): Promise<{ variantId: string; pricePaisa: number; sku: string }> {
  const sku = 'CONC-' + randomUUID().slice(0, 8).toUpperCase();
  const created = await api('/products', 'POST', {
    name: 'Concurrency Kameez',
    taxClass: 'textile',
    status: 'active',
    variants: [{ sku, size: 'M', color: 'Green', pricePaisa: 100000, stock, lowStockThreshold: 0 }]
  });
  assert.equal(created.status, 201, 'product created: ' + JSON.stringify(created.json));
  return { variantId: created.json?.variants?.[0]?.id ?? '', pricePaisa: 100000, sku };
}

async function variantStock(variantId: string): Promise<number> {
  const rows = await pgRows<{ stock: number }>('SELECT stock FROM variants WHERE id = $1::uuid AND tenant_id = $2::uuid', [
    variantId,
    TENANT
  ]);
  return Number(rows[0]?.stock ?? -1);
}

/** POS checkout of one unit of the variant; returns {status, json, orderNumber}. */
async function posCheckoutOne(variantId: string, pricePaisa: number, deviceId: string, idempotencyKey?: string): Promise<{ status: number; json: any }> {
  const cart = await api('/pos/carts', 'POST', { device_id: deviceId });
  if (cart.status !== 201 && cart.status !== 200) return cart;
  const cartId = cart.json?.id ?? '';
  const add = await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 1 });
  if (add.status !== 201 && add.status !== 200) return add;
  const headers: Record<string, string> = {};
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return api('/pos/carts/' + cartId + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: pricePaisa }] }, headers);
}

/** Storefront COD checkout of one unit; distinct phone per request. */
async function storefrontCheckoutOne(variantId: string, i: number): Promise<{ status: number; json: any }> {
  const phone = '031' + String(1000000 + i * 137).padStart(8, '0').slice(-8);
  return api('/s/' + TENANT_SLUG + '/checkout', 'POST', {
    customer: { name: 'Conc Buyer ' + i, phone, address: 'Conc Street ' + i },
    payment: 'cod',
    items: [{ variantId, qty: 1 }]
  });
}

// --- the suite ---

async function main(): Promise<void> {
  const { check, finish } = createChecker('=== Concurrency Suite (live API + Postgres) ===');

  await ensureTenant();

  try {
    // ---------------------------------------------------------------- (a) POS
    await check('oversell: 12 parallel POS checkouts on stock 5 — exactly 5 succeed, 7 get 409 STOCK_INSUFFICIENT', async () => {
      const { variantId, pricePaisa } = await createVariant(5);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) => posCheckoutOne(variantId, pricePaisa, 'conc-device-' + i))
      );
      const ok = results.filter((r) => r.status === 200 || r.status === 201);
      const insufficient = results.filter((r) => r.status === 409 && r.json?.code === 'STOCK_INSUFFICIENT');
      const other = results.filter((r) => !(r.status === 200 || r.status === 201) && !(r.status === 409 && r.json?.code === 'STOCK_INSUFFICIENT'));
      assert.equal(ok.length, 5, 'exactly 5 checkouts succeed — got ' + results.map((r) => r.status + '/' + (r.json?.code ?? '')).join(', '));
      assert.equal(insufficient.length, 7, '7 losers get 409 STOCK_INSUFFICIENT');
      assert.deepEqual(other.map((r) => [r.status, r.json?.code]), [], 'no unexpected outcomes');
      const numbers = new Set(ok.map((r) => r.json?.order?.number));
      assert.equal(numbers.size, 5, 'distinct order numbers');
      assert.equal(await variantStock(variantId), 0, 'final stock is zero');
      const moves = await pgRows<{ n: number; sum: number }>(
        "SELECT count(*)::int AS n, COALESCE(SUM(delta), 0)::int AS sum FROM stock_movements WHERE tenant_id = $1::uuid AND variant_id = $2::uuid AND reason = 'sale'",
        [TENANT, variantId]
      );
      assert.equal(Number(moves[0]?.n ?? 0), 5, 'exactly 5 sale movements');
      assert.equal(Number(moves[0]?.sum ?? 0), -5, 'movements sum to -5');
    });

    // --------------------------------------------------------- (a2) storefront
    await check('oversell: 12 parallel storefront checkouts on restocked 5 — exactly 5 succeed', async () => {
      const { variantId } = await createVariant(0);
      await pg('UPDATE variants SET stock = 5 WHERE id = $1::uuid AND tenant_id = $2::uuid', [variantId, TENANT]);
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => storefrontCheckoutOne(variantId, i)));
      const ok = results.filter((r) => r.status === 200 || r.status === 201);
      const insufficient = results.filter((r) => r.status === 409 && r.json?.code === 'STOCK_INSUFFICIENT');
      const other = results.filter((r) => !(r.status === 200 || r.status === 201) && !(r.status === 409 && r.json?.code === 'STOCK_INSUFFICIENT'));
      assert.equal(ok.length, 5, 'exactly 5 succeed — got ' + results.map((r) => r.status + '/' + (r.json?.code ?? '')).join(', '));
      assert.equal(insufficient.length, 7, '7 losers get 409 STOCK_INSUFFICIENT');
      assert.deepEqual(other.map((r) => [r.status, r.json?.code]), [], 'no unexpected outcomes');
      const numbers = new Set(ok.map((r) => r.json?.order?.number));
      assert.equal(numbers.size, 5, 'distinct order numbers');
      assert.equal(await variantStock(variantId), 0, 'final stock is zero');
    });

    // -------------------------------------------- (b) concurrent idempotency
    await check('idempotency: 6 parallel checkouts under one key — one order, one deduction, identical replay receipts', async () => {
      const { variantId, pricePaisa } = await createVariant(10);
      const key = randomUUID();
      // Seed one cart up front so every parallel request targets the same
      // cart+payload (identical request hash) — a pure key race.
      const cart = await api('/pos/carts', 'POST', { device_id: 'conc-idem-device' });
      const cartId = cart.json?.id ?? '';
      await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 1 });
      const payload = { payments: [{ method: 'cash', amountPaisa: pricePaisa }] };
      const fire = () => api('/pos/carts/' + cartId + '/checkout', 'POST', payload, { 'Idempotency-Key': key });

      const burst = await Promise.all(Array.from({ length: 6 }, () => fire()));
      const ok = burst.filter((r) => r.status === 200 || r.status === 201);
      const busy = burst.filter((r) => r.status === 409 && ['CHECKOUT_IN_PROGRESS', 'CART_COMPLETED', 'IDEMPOTENCY_KEY_REUSED'].includes(r.json?.code));
      const other = burst.filter((r) => !(r.status === 200 || r.status === 201) && !busy.includes(r));
      assert.ok(ok.length >= 1, 'at least one checkout owns the key — got ' + burst.map((r) => r.status + '/' + (r.json?.code ?? '')).join(', '));
      assert.deepEqual(other.map((r) => [r.status, r.json?.code]), [], 'losers are only in-flight/cart races');
      const receipt = ok[0].json;
      // Losers that raced the claim either 409 (in-flight/cart) or replay the
      // committed receipt — every 2xx response must be byte-identical.
      for (const r of ok) assert.deepEqual(r.json, receipt, 'parallel receipts identical');

      // Replay path: every re-fire (sequential now) returns the identical receipt.
      for (let i = 0; i < 5; i++) {
        const replay = await fire();
        assert.ok(replay.status === 200 || replay.status === 201, 'replay ' + i + ' is a receipt: ' + replay.status + ' ' + JSON.stringify(replay.json));
        assert.equal(replay.json?.order?.number, receipt?.order?.number, 'same order number');
        assert.equal(replay.json?.invoice?.number, receipt?.invoice?.number, 'same invoice number');
        assert.deepEqual(replay.json, receipt, 'byte-identical replay receipt');
      }

      // Durability: exactly one order row for the winner's number (earlier
      // cases share this scratch tenant and leave their own orders behind).
      const orders = await pgRows<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1::uuid AND number = $2', [TENANT, receipt?.order?.number]);
      assert.equal(Number(orders[0]?.n ?? 0), 1, 'exactly one order row for the receipt');
      assert.equal(await variantStock(variantId), 9, 'stock deducted exactly once');
      const keys = await pgRows<{ n: number }>('SELECT count(*)::int AS n FROM checkout_idempotency WHERE tenant_id = $1::uuid AND key = $2', [TENANT, key]);
      assert.equal(Number(keys[0]?.n ?? 0), 1, 'exactly one idempotency row');
    });

    await check('AUD-C1-012: a rejected same-key different-payload checkout leaves the original claim intact', async () => {
      const { variantId, pricePaisa } = await createVariant(10);
      const key = randomUUID();
      const cart = await api('/pos/carts', 'POST', { device_id: 'conc-idem-foreign-device' });
      const cartId = cart.json?.id ?? '';
      await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 1 });
      const payload = { payments: [{ method: 'cash', amountPaisa: pricePaisa }] };
      const winner = await api('/pos/carts/' + cartId + '/checkout', 'POST', payload, { 'Idempotency-Key': key });
      assert.ok(winner.status === 200 || winner.status === 201, 'winner owns the key: ' + winner.status);
      const receipt = winner.json;
      // Same key, DIFFERENT payload -> 409 IDEMPOTENCY_KEY_REUSED and the
      // original claim must survive (the old catch released it unconditionally
      // and a replay of the original payload would then mint a duplicate order).
      const reuse = await api(
        '/pos/carts/' + cartId + '/checkout',
        'POST',
        { payments: [{ method: 'cash', amountPaisa: pricePaisa + 100 }] },
        { 'Idempotency-Key': key }
      );
      assert.equal(reuse.status, 409, 'reuse rejected');
      assert.equal(reuse.json?.code, 'IDEMPOTENCY_KEY_REUSED', 'reuse code');
      const replay = await api('/pos/carts/' + cartId + '/checkout', 'POST', payload, { 'Idempotency-Key': key });
      assert.ok(replay.status === 200 || replay.status === 201, 'replay after rejected reuse returns the receipt: ' + replay.status);
      assert.equal(replay.json?.order?.number, receipt?.order?.number, 'replay returns the ORIGINAL order');
      const orders = await pgRows<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1::uuid AND number = $2', [TENANT, receipt?.order?.number]);
      assert.equal(Number(orders[0]?.n ?? 0), 1, 'no duplicate order was created');
      const keys = await pgRows<{ n: number }>('SELECT count(*)::int AS n FROM checkout_idempotency WHERE tenant_id = $1::uuid AND key = $2', [TENANT, key]);
      assert.equal(Number(keys[0]?.n ?? 0), 1, 'claim row survived the rejected reuse');
    });

    // ------------------------------------- (b2) direct-endpoint idempotent replay
    await check('SYS-API-003: POST /pos/checkout re-fire returns the byte-identical committed receipt', async () => {
      const { variantId, pricePaisa } = await createVariant(5);
      const key = randomUUID();
      const body = { items: [{ variantId, qty: 1 }], payments: [{ method: 'cash', amountPaisa: pricePaisa }] };
      const first = await api('/pos/checkout', 'POST', body, { 'Idempotency-Key': key });
      assert.ok(first.status === 200 || first.status === 201, 'first direct checkout: ' + first.status + ' ' + JSON.stringify(first.json));
      const receipt = first.json;
      assert.equal(typeof receipt?.total_paisa, 'number', 'SYS-MOB-001: top-level committed total returned');
      assert.equal(receipt?.total_paisa, receipt?.order?.totalPaisa, 'top-level total matches the order');
      // Before SYS-API-003 the outer pre-check hashed the direct payload while
      // checkout stored the cart-path hash, so EVERY same-payload retry 409'd.
      const burst = await Promise.all(Array.from({ length: 3 }, () => api('/pos/checkout', 'POST', body, { 'Idempotency-Key': key })));
      for (const r of burst) {
        assert.ok(r.status === 200 || r.status === 201, 're-fire returns a receipt: ' + r.status + ' ' + JSON.stringify(r.json));
        assert.deepEqual(r.json, receipt, 'byte-identical re-fire receipt');
      }
      const orders = await pgRows<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1::uuid AND number = $2', [TENANT, receipt?.order?.number]);
      assert.equal(Number(orders[0]?.n ?? 0), 1, 'exactly one order row');
      assert.equal(await variantStock(variantId), 4, 'stock deducted exactly once');
    });

    // ---------------------------------------- (b3) cart lifecycle row lock
    await check('SYS-DB-001: concurrent key-less checkouts of one cart produce exactly one sale', async () => {
      const { variantId, pricePaisa } = await createVariant(5);
      const cart = await api('/pos/carts', 'POST', { device_id: 'conc-cartlock-device' });
      const cartId = cart.json?.id ?? '';
      await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 1 });
      const payload = { payments: [{ method: 'cash', amountPaisa: pricePaisa }] };
      // No Idempotency-Key at all: the only guard is the cart row transition.
      const burst = await Promise.all(Array.from({ length: 3 }, () => api('/pos/carts/' + cartId + '/checkout', 'POST', payload)));
      const ok = burst.filter((r) => r.status === 200 || r.status === 201);
      const losers = burst.filter((r) => r.status === 409 && r.json?.code === 'CART_COMPLETED');
      assert.equal(ok.length, 1, 'exactly one checkout commits — got ' + burst.map((r) => r.status + '/' + (r.json?.code ?? '')).join(', '));
      assert.equal(losers.length, 2, 'the other two get 409 CART_COMPLETED');
      assert.equal(await variantStock(variantId), 4, 'stock deducted exactly once');
      const cartRows = await pgRows<{ status: string }>('SELECT status FROM pos_carts WHERE id = $1::uuid AND tenant_id = $2::uuid', [cartId, TENANT]);
      assert.equal(cartRows[0]?.status, 'completed', 'cart row ends completed');
    });

    // ---------------------------------------------- (c) webhook retry/backoff
    await check('webhooks: 500-then-200 endpoint succeeds with failure-only attempts and growing backoff gaps', async () => {
      const sink = await startLocalWebhookSink(500);
      try {
        const registered = await api('/webhooks', 'POST', { url: sink.url });
        assert.equal(registered.status, 201, 'webhook registered: ' + JSON.stringify(registered.json));
        const endpointId: string = registered.json?.id ?? '';

        // Fire one order.created event.
        const { variantId, pricePaisa } = await createVariant(3);
        const checkout = await posCheckoutOne(variantId, pricePaisa, 'conc-wh-device');
        assert.ok(checkout.status === 200 || checkout.status === 201, 'checkout for webhook trigger: ' + checkout.status);

        const outboxRow = () =>
          pgRows<{ id: string; status: string; attempts: number; next_attempt_at: Date }>(
            "SELECT id::text AS id, status, attempts, next_attempt_at FROM outbox_events WHERE tenant_id = $1::uuid AND payload->>'endpointId' = $2 ORDER BY created_at DESC LIMIT 1",
            [TENANT, endpointId]
          ).then((rows) => rows[0]);

        // Start the gap recorder BEFORE the first claim so every retry
        // transition is observed while the endpoint is still failing.
        const gaps: number[] = [];
        let lastNext: number | null = null;
        let lastAttempts = -1;
        const donePromise = waitFor(async () => {
          const row = await outboxRow();
          if (!row) return false;
          if (row.attempts !== lastAttempts) {
            lastAttempts = row.attempts;
            const at = new Date(row.next_attempt_at).getTime();
            if (lastNext !== null && at > lastNext) gaps.push(Math.round((at - lastNext) / 1000));
            lastNext = at;
          }
          return row.status === 'done' ? row : false;
        }, 40000, 'successful delivery');

        // Flip the sink to success after the first two failed deliveries.
        await sink.waitForRequests(2, 30000);
        sink.setResponse(200);

        // Delivery eventually succeeds on the third attempt.
        const final = await donePromise;
        assert.equal(final.attempts, 2, 'attempts count FAILURES only (post-033 semantics)');
        assert.ok(gaps.length >= 1, 'observed at least one retry gap: ' + JSON.stringify(gaps));
        // The observer POLLS next_attempt_at, so a transition can be missed
        // (two 5s gaps merge into one ~10-15s observation) on slow CI
        // runners. Assert the semantic guarantees tolerantly: every observed
        // gap is a positive 5s*2^n backoff step (or a merge of consecutive
        // steps, <= 25s) and the series never DECREASES by more than poll
        // jitter (2s) — a shrinking backoff would still fail.
        for (const g of gaps) {
          assert.ok(g >= 3 && g <= 25, 'observed gap is a 5s*2^n step or a merge of steps — got ' + g + 's');
        }
        for (let i = 1; i < gaps.length; i++) {
          assert.ok(gaps[i] >= gaps[i - 1] - 2, 'gaps do not shrink: ' + JSON.stringify(gaps));
        }
        const ep = await pgRows<{ consecutive_failures: number }>('SELECT consecutive_failures FROM webhook_endpoints WHERE id = $1::uuid', [endpointId]);
        assert.equal(Number(ep[0]?.consecutive_failures ?? -1), 0, 'success resets consecutive_failures');
        assert.ok(sink.getRequests().length >= 3, 'sink saw the two failures and the success');
      } finally {
        await sink.close();
      }
    });

    await check('webhooks: always-500 endpoint terminates at MAX_ATTEMPTS=8 with exponential backoff', async () => {
      const sink = await startLocalWebhookSink(500);
      try {
        const registered = await api('/webhooks', 'POST', { url: sink.url });
        assert.equal(registered.status, 201, 'webhook registered: ' + JSON.stringify(registered.json));
        const endpointId: string = registered.json?.id ?? '';

        const { variantId, pricePaisa } = await createVariant(3);
        const checkout = await posCheckoutOne(variantId, pricePaisa, 'conc-wh-fail-device');
        assert.ok(checkout.status === 200 || checkout.status === 201, 'checkout for webhook trigger: ' + checkout.status);

        const outboxRow = () =>
          pgRows<{ id: string; status: string; attempts: number; next_attempt_at: Date; last_error: string | null }>(
            "SELECT id::text AS id, status, attempts, next_attempt_at, last_error FROM outbox_events WHERE tenant_id = $1::uuid AND payload->>'endpointId' = $2 ORDER BY created_at DESC LIMIT 1",
            [TENANT, endpointId]
          ).then((rows) => rows[0]);

        // Expected schedule: failure k uses delay = round(min(600, 5 * 2^(k-1)))
        // for k = 1..7 -> 3,5,10,20,40,80,160 seconds; the 8th failure gives up.
        const expectedDelay = (failuresSoFar: number) =>
          Math.round(Math.min(600, 5 * Math.pow(2, failuresSoFar - 1)));

        const observedGaps: { gap: number; afterFailures: number }[] = [];
        let lastNext: number | null = null;
        let lastAttempts = -1;

        await waitFor(async () => {
          const row = await outboxRow();
          if (!row) return false;
          if (row.attempts !== lastAttempts) {
            lastAttempts = row.attempts;
            const at = new Date(row.next_attempt_at).getTime();
            if (lastNext !== null && row.status !== 'failed') {
              observedGaps.push({ gap: Math.round((at - lastNext) / 1000), afterFailures: row.attempts });
            }
            lastNext = at;
            // Clock compression: skip the real sleep so the suite stays fast
            // (the system-computed delays were already recorded above). The
            // next transition's gap is then measured from the fast-forward
            // instant, so the system-computed delay is recovered directly.
            if (row.status === 'pending' && row.attempts < 8) {
              await pg('UPDATE outbox_events SET next_attempt_at = now() WHERE id = $1::uuid', [row.id]);
              lastNext = Date.now();
            }
          }
          return row.status === 'failed';
        }, 120000, 'terminal failed status');

        const final = await outboxRow();
        assert.equal(final.status, 'failed', 'terminal state is failed');
        assert.equal(final.attempts, 8, 'exactly MAX_ATTEMPTS failures');
        assert.ok((final.last_error ?? '').length > 0, 'last_error recorded');
        assert.ok(observedGaps.length >= 6, 'retry transitions observed (7 if the 0->1 transition was caught): ' + JSON.stringify(observedGaps));
        for (const { gap, afterFailures } of observedGaps) {
          const expected = expectedDelay(afterFailures - 1);
          assert.ok(
            Math.abs(gap - expected) <= 6,
            `gap after ${afterFailures} failures: ${gap}s vs expected ${expected}s (+-6s tolerance)`
          );
        }
        const gapsSorted = observedGaps.map((o) => o.gap);
        // Poll-merges: a missed transition merges two consecutive delays into
        // one observation, so exact monotonicity is not guaranteed on slow
        // runners. The per-gap +-6s tolerance above already pins each value
        // to its expected 5s*2^n slot; monotonicity is then implied by the
        // slot sequence (no explicit strict-order assert).
        assert.ok(
          gapsSorted.every((g, i) => i === 0 || g >= gapsSorted[i - 1] - 12),
          'gaps never shrink beyond a merged observation: ' + JSON.stringify(gapsSorted)
        );
        const ep = await pgRows<{ active: boolean; consecutive_failures: number }>('SELECT active, consecutive_failures FROM webhook_endpoints WHERE id = $1::uuid', [endpointId]);
        assert.equal(ep[0]?.active, true, 'endpoint stays active below the 20-failure disable threshold');
        assert.equal(Number(ep[0]?.consecutive_failures ?? -1), 8, 'consecutive_failures counts every failed delivery');
      } finally {
        await sink.close();
      }
    });

  } catch (err) {
    console.error('concurrency suite aborted:', err);
    process.exitCode = 1;
  } finally {
    // Hygiene: retire the scratch tenant and everything it created.
    try {
      await cleanupTenant();
    } catch (cleanupErr) {
      console.error('concurrency cleanup failed:', cleanupErr);
    }
    finish();
  }
}

void main();
