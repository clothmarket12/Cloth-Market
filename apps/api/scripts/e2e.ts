// End-to-end verification suite: runs against a live API instance and asserts
// the platform's core behaviors (tenant isolation, atomic checkout,
// idempotency, BR-11 transitions, returns, billing, notifications).
//
//   pnpm --filter @clothmarket/api test:e2e
//   (requires the API running: pnpm dev:api)
//
// SAFETY: run against a dedicated development database only. The suite
// provisions tenants 2222.../3333.../5555..., deletes products for the
// scratch limit tenant, and (with E2E_CLEAN_OTP=1) truncates OTP state.
// Sections are order-dependent (later sections reuse earlier IDs); a
// mid-suite failure can cascade, so investigate the FIRST failure.
//
// qa-10 (6.11) section registry: the console.log-delimited blocks of main()
// are registered as `sections: {name, deps, run}[]` and run in registry
// order. Default mode runs every section — identical to the pre-registry
// suite. Optional selection env vars:
//   E2E_SECTIONS=1-5,9      run only the listed sections (plus the sections
//                           they depend on, in registry order) — debug filter
//   E2E_SHARD=i            with E2E_SHARD_COUNT=n: each shard process runs
//                           the sections whose index % n === i plus their
//                           transitive dependencies. Every shard seeds its
//                           own tenants (see E2E_TENANT_NS below), so N
//                           processes can run in parallel against one API +
//                           one database without cross-pollution. With
//                           sharding set, E2E_CLEAN_OTP truncates OTP state
//                           on shard 0 only.
//   E2E_TENANT_NS          suffix namespacing every suite-provisioned tenant
//                           ID and slug (default '' reproduces the historical
//                           UUIDs; shard mode defaults to '-s<i>'). The
//                           migration-seeded demo tenant stays shared — the
//                           handful of sections that mutate it briefly
//                           (settings PATCH in 37, suspend/restore in 42)
//                           can in theory race across parallel shards.

import { Client, QueryResultRow } from 'pg';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { recordFailure } from './lib/failure-dump';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const BASE = process.env.E2E_BASE ?? 'http://localhost:3000/api/v1';
// qa-09: this suite performs destructive writes (tenant/product/OTP DELETEs).
// It must NEVER default to a hardcoded database, and the target name must be
// an obvious test database — or the run explicitly opts in via
// E2E_ALLOW_LOCAL_DB=1 (the developer's own dev database).
const rawE2eDbUrl = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
if (!rawE2eDbUrl) {
  console.error('E2E suite requires an explicit DATABASE_URL (or E2E_DATABASE_URL) — refusing to run with a hardcoded default.');
  process.exit(2);
}
{
  let dbName = '';
  try {
    dbName = new URL(rawE2eDbUrl).pathname.replace(/^\//, '');
  } catch {
    /* fall through to the guard below */
  }
  const safeName = /(_e2e|_test|e2e|test)$/i.test(dbName) || process.env.E2E_ALLOW_LOCAL_DB === '1';
  if (!safeName) {
    console.error(
      `E2E suite refuses database "${dbName}": the name must match _e2e/_test, or set E2E_ALLOW_LOCAL_DB=1 to explicitly allow a local development database.`
    );
    process.exit(2);
  }
}
const DATABASE_URL = rawE2eDbUrl;
// Under least privilege (013) the app role cannot write tenants; tenant
// provisioning in this suite uses the superuser connection when available
// (in CI the app role IS the superuser, so the fallback suffices).
const SUPER_URL = process.env.PG_SUPER_URL;
// qa-10 (6.11): tenant IDs and slugs derive from E2E_TENANT_NS so parallel
// shard processes get DISJOINT tenants against the same API + database. An
// empty namespace reproduces the historical UUIDs exactly. In shard mode the
// namespace defaults to '-s<i>' unless E2E_TENANT_NS is set explicitly.
const TENANT_NS = (
  process.env.E2E_TENANT_NS ??
  (process.env.E2E_SHARD !== undefined ? '-s' + process.env.E2E_SHARD : '')
).toLowerCase(); // SYS5-e2e: tenants.slug CHECK is ^[a-z0-9-]{3,30}$ — a
// namespace like '-fullN' (uppercase) violates it at tenant INSERT time.
// IDs derive from the normalized value via nsSuffix, so a run stays
// self-consistent.
function nsSuffix(ns: string): string {
  if (!ns) return '';
  return createHash('sha256').update(ns).digest('hex').slice(0, 12);
}
const NS_SUFFIX = nsSuffix(TENANT_NS);
// qa-10 (6.11) CI fix: generated SKUs/slugs/keys must be unique within a
// tenant AND across the parallel shard processes sharing one database. A bare
// Date.now() collides when two shards (or two loop iterations) land in the
// same millisecond (observed on CI: duplicate variants_sku_uniq). The
// per-process monotonic counter disambiguates within a process; TENANT_NS
// makes each shard's generated values disjoint across processes.
let genSeq = 0;
function nowSuffix(): string {
  genSeq += 1;
  // AUD-C4-001b: base36 timestamp — shops.slug is varchar(30) with a
  // ^[a-z0-9-]{3,30}$ CHECK, and the decimal 13-digit form pushed
  // slug-bearing suffixes past 30 chars once the counter/TENANT_NS grew.
  // Base36 (8 chars, still monotonic per ms) keeps every generated slug
  // comfortably inside the constraint while the counter + TENANT_NS retain
  // their cross-process disambiguation.
  return Date.now().toString(36) + '-' + genSeq + TENANT_NS;
}
// Isolated test tenant (separate from the demo tenant in migrations).
const TENANT = '22222222-2222-4222-8222-' + (NS_SUFFIX || '222222222222');
const OTHER = '33333333-3333-4333-8333-' + (NS_SUFFIX || '333333333333');
// The demo tenant is migration-seeded (fixed ID + 'demo-shop' slug), so it
// stays shared by every shard process.
const DEMO = '11111111-1111-4111-8111-111111111111';
// Scratch tenant used only by the F-024 plan-limit check (section 6).
const LIMIT_TENANT = '55555555-5555-4555-8555-' + (NS_SUFFIX || '555555555555');
// dash-08: scratch tenant for the pending-capture + verify flow (section 6).
const BILLING_TENANT = '66666666-6666-4666-8666-' + (NS_SUFFIX || '666666666666');
// tenants.slug is unique per row, so the suite-provisioned slugs must be
// namespaced too.
const TENANT_SLUG = 'e2e-shop' + TENANT_NS;
const OTHER_SLUG = 'e2e-other' + TENANT_NS;
const LIMIT_SLUG = 'limit-shop' + TENANT_NS;
const BILLING_SLUG = 'billing-shop' + TENANT_NS;
const USER = 'e2e-owner';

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

// qa-10 (6.11): row-count delta assertions. countRows snapshots COUNT(*);
// assertDelta runs a flow between two snapshots and checks the exact delta —
// a durable proof that a flow wrote (or, with delta 0, did NOT write) the
// rows it claims, independent of prior-run residue in the dev database.
async function countRows(table: string, where?: string): Promise<number> {
  const rows = await pgRows<{ n: number }>(
    'SELECT count(*)::int AS n FROM ' + table + (where ? ' WHERE ' + where : '')
  );
  return Number(rows[0]?.n ?? 0);
}

async function assertDelta<T>(
  label: string,
  table: string,
  delta: number,
  flow: () => Promise<T>,
  where?: string
): Promise<T> {
  const before = await countRows(table, where);
  const result = await flow();
  const after = await countRows(table, where);
  check(label, after - before === delta, { before, after, delta: after - before });
  return result;
}

// Onboarding creates the tenants row before catalog/order writes can
// reference it (FK); the suite seeds its own test tenants directly.
async function ensureTenants(): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  await client.query(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'E2E Test Shop', 'approved'), ($3, $4, 'E2E Other Shop', 'approved') ON CONFLICT (id) DO NOTHING",
    [TENANT, TENANT_SLUG, OTHER, OTHER_SLUG]
  );
  // DB-001/adm-04: 036 demotes the legacy 023 seed admin (TOTP-less). The E14
  // self-block check and the admin per-request re-validation need an ACTIVE
  // platform admin with a TOTP secret (satisfies the 036 CHECK invariant).
  await client.query(
    "DELETE FROM users WHERE phone = '+923099999991' AND id <> '00000000-0000-4000-8000-000000000009'"
  );
  await client.query(
    `INSERT INTO users (id, phone, name, status, is_platform_admin, totp_secret)
     VALUES ('00000000-0000-4000-8000-000000000009', '+923099999991', 'E2E Platform Admin', 'active', true, 'JBSWY3DPEHPK3PXP')
     ON CONFLICT (id) DO UPDATE
       SET is_platform_admin = true,
           status = 'active'::user_status,
           totp_secret = COALESCE(users.totp_secret, EXCLUDED.totp_secret),
           updated_at = now()`
  );
  // P3-C01 hygiene: that check performs one failed PIN verify per run on
  // 03005554444; reset the accumulated lock so reruns stay deterministic.
  await client.query(
    `UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL
      WHERE phone IN ('03005554444', '+923005554444', '923005554444')
         OR normalize_pk_phone(phone) = normalize_pk_phone('03005554444')`
  );

  // adm-17: seed an owner user + role_assignment for TENANT up front
  // (idempotent; section 36 re-seeds the same rows) so the section-14
  // suspend triggers the owner SMS from the very first run.
  await client.query(
    `INSERT INTO users (id, phone, name, status)
     VALUES ('66666666-6666-4666-8666-666666666666', '03011119999', 'E2E Owner', 'active')
     ON CONFLICT (phone) DO UPDATE SET status = 'active'`
  );
  await client.query(
    `INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
     VALUES ('66666666-6666-4666-8666-666666666666', $1, 'owner', 'active')
     ON CONFLICT (user_id, tenant_id) DO NOTHING`,
    [TENANT]
  );

  // The suite creates many products per run; keep the E2E tenant on Pro
  // (limit 10000) so accumulated products never trip F-024's lower caps.
  await client.query(
    `UPDATE subscriptions SET plan_id = '10000000-0000-4000-8000-000000000004'
      WHERE tenant_id = $1 AND status IN ('trial', 'active', 'dunning')`,
    [TENANT]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
     SELECT $1, '10000000-0000-4000-8000-000000000004', 'monthly', 'active', now() + interval '1 year'
     WHERE NOT EXISTS (
       SELECT 1 FROM subscriptions WHERE tenant_id = $1 AND status IN ('trial', 'active', 'dunning')
     )`,
    [TENANT]
  );

  // SYS2-DB-007 gate: the storefront checkout sections run against the DEMO
  // tenant, but the billing sections (which run FIRST in shard order) leave
  // cancelled rows behind — tenant_subscription_state then returns
  // 'cancelled' and every /s/demo-shop/checkout 403s. Mirror the TENANT
  // seeding above: keep existing active/trial/dunning rows on Pro, and only
  // INSERT a fresh active row when none exists. Never reactivate cancelled
  // rows — multiple cancelled rows are legal, but TWO active rows would trip
  // the subscriptions_one_active_idx partial unique index.
  await client.query(
    `UPDATE subscriptions SET plan_id = '10000000-0000-4000-8000-000000000004'
      WHERE tenant_id = '11111111-1111-4111-8111-111111111111' AND status IN ('trial', 'active', 'dunning')`
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
     SELECT '11111111-1111-4111-8111-111111111111', '10000000-0000-4000-8000-000000000004', 'monthly', 'active', now() + interval '1 year'
     WHERE NOT EXISTS (
       SELECT 1 FROM subscriptions WHERE tenant_id = '11111111-1111-4111-8111-111111111111' AND status IN ('trial', 'active', 'dunning')
     )`
  );

  // F-024 coverage: seed a scratch tenant on Free Trial with exactly 50
  // products so section 6 can assert the 51st is rejected. Idempotent: the
  // scratch tenant's products never gain orders, so a plain DELETE is safe.
  await client.query(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Limit Test Shop', 'approved') ON CONFLICT (id) DO NOTHING",
    [LIMIT_TENANT, LIMIT_SLUG]
  );
  await client.query(
    `UPDATE subscriptions SET plan_id = '10000000-0000-4000-8000-000000000001'
      WHERE tenant_id = $1 AND status IN ('trial', 'active', 'dunning')`,
    [LIMIT_TENANT]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
     SELECT $1, '10000000-0000-4000-8000-000000000001', 'monthly', 'active', now() + interval '1 year'
     WHERE NOT EXISTS (
       SELECT 1 FROM subscriptions WHERE tenant_id = $1 AND status IN ('trial', 'active', 'dunning')
     )`,
    [LIMIT_TENANT]
  );
  await client.query('DELETE FROM products WHERE tenant_id = $1', [LIMIT_TENANT]);
  await client.query(
    `INSERT INTO products (id, tenant_id, name, tax_class, status)
     SELECT gen_random_uuid(), $1, 'Limit Product ' || g, 'zero', 'active'
     FROM generate_series(1, 50) AS g`,
    [LIMIT_TENANT]
  );
  await client.query(
    `INSERT INTO variants (id, product_id, tenant_id, sku, price_paisa, stock)
     SELECT gen_random_uuid(), p.id, $1, 'LIM-SKU-' || row_number() OVER (), 100000, 1
     FROM products p
     WHERE p.tenant_id = $1`,
    [LIMIT_TENANT]
  );

  // dash-08 coverage: scratch tenant for the pending-capture + verify flow.
  // Idempotent: the tenant row is ON CONFLICT DO NOTHING and its
  // subscriptions are cleared each run so the capture assertions start clean.
  await client.query(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Billing Test Shop', 'approved') ON CONFLICT (id) DO NOTHING",
    [BILLING_TENANT, BILLING_SLUG]
  );
  await client.query('DELETE FROM subscriptions WHERE tenant_id = $1', [BILLING_TENANT]);
  await client.end();
}

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    passed += 1;
    console.log('  ✓ ' + name);
  } else {
    failed += 1;
    const detailText = detail !== undefined ? JSON.stringify(detail).slice(0, 200) : '';
    console.log('  ✗ ' + name + (detailText ? ' — ' + detailText : ''));
    // AUD-C1-055: persist the failure for the CI artifact (no-op without
    // CI_RESULTS_DIR) so red shard runs carry the failed-check context.
    recordFailure('e2e', name, detailText);
  }
}

// SEC-001: 'admin-*' dev identities now require the matching DEV_ADMIN_TOKEN
// (fail-closed when unset). The API server and this suite load the same env
// (.env locally, ci.yml step env in CI), so read it once here and send it
// with every admin impersonation.
const DEV_ADMIN_TOKEN = process.env.DEV_ADMIN_TOKEN ?? '';
function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'X-Dev-User-Id': 'admin-1',
    'X-Dev-Tenant-Id': '',
    ...(DEV_ADMIN_TOKEN ? { 'X-Dev-Admin-Token': DEV_ADMIN_TOKEN } : {}),
    ...extra
  };
}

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
      'X-Dev-Tenant-Id': TENANT,
      'X-Dev-User-Id': USER,
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json };
}

type SectionDef = { name: string; deps: string[]; run: () => Promise<void> };

function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// BR-10: request a pos_sensitive OTP and exchange it for an elevation token.
async function elevationToken(): Promise<string> {
  const phone = '0300' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
  const req = await api('/auth/otp/request', 'POST', { phone, purpose: 'pos_sensitive' });
  if (req.status !== 201 || !req.json?.devCode) return '';
  const res = await api('/auth/pin/verify', 'POST', { phone, pin: req.json.devCode, purpose: 'pos_sensitive' });
  return res.json?.elevation_token ?? '';
}

// RFC 6238 TOTP (mirror of apps/api/src/modules/auth/totp.service.ts) so the
// suite can compute valid codes from an enrolled secret.
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function totpCode(secret: string): string {
  const key = b32decode(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(buf).digest();
  const offset = h[h.length - 1] & 0x0f;
  const num = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(num % 1000000).padStart(6, '0');
}

async function main(): Promise<void> {
  await ensureTenants();
  // Global OTP cleanup is opt-in to avoid clobbering a shared dev DB's live
  // challenges (audit: suite runs against the same DB as the dev API).
  // Sharded runs (E2E_SHARD) truncate OTP state on shard 0 only — other
  // shards rely on per-phone cleanup (random phones + targeted DELETEs).
  if (process.env.E2E_CLEAN_OTP === '1' && (process.env.E2E_SHARD === undefined || process.env.E2E_SHARD === '0')) {
    await pg('DELETE FROM otp_rate_windows');
    await pg('DELETE FROM otp_challenges');
  }
  // Loyalty balances accumulate across suite runs: baseline before any
  // checkout earns points.
  const loyaltyBaseResp = await api('/loyalty?phone=03009990000');
  const loyaltyBase = typeof loyaltyBaseResp.json?.balance === 'number' ? loyaltyBaseResp.json.balance : 0;
  const sections: SectionDef[] = [];
  // qa-10 (6.11): variables shared across section functions. The original
  // flat main() declared these inline between sections; the registry lifts
  // them here (later sections reuse earlier IDs — default mode runs every
  // section in order, preserving the original data flow).
  let productId = '';
  let variantId = '';
  let addedVariantId = '';
  let orderId = '';
  let invoiceId = '';
  let orderNumber = '';
  // Per-run SKU keeps the suite idempotent (SKUs are unique per tenant).
  const sku = 'E2E-KAM-' + nowSuffix();
  // Section 25 -> 26 hand-off: shop-registration response + support token.
  let regJson: any = null;
  let supTok = '';
  // Section 27 -> 28 hand-off: Pass-3 product id/variant.
  let p3VarId = '';
  let p3ProdId = '';

  sections.push({ name: '1', deps: [], run: async () => {
  console.log('\n=== 1. Health ===');
  {
    const r = await api('/health');
    check('health 200', r.status === 200, r.status);
  }
  }});

  sections.push({ name: '1b', deps: [], run: async () => {
  console.log('\n=== 1b. DB-006: loyalty ledger phone indexes (056) ===');
  {
    const idx = await pgRows<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'loyalty_ledger' " +
        "AND indexname IN ('loyalty_ledger_tenant_phone_created_idx', 'loyalty_ledger_tenant_norm_phone_idx')"
    );
    check('loyalty_ledger has both phone indexes', idx.length === 2, idx);
  }
  }});

  sections.push({ name: '2', deps: [], run: async () => {
  console.log('\n=== 2. Tenant isolation (catalog) ===');
  {
    const created = await api('/products', 'POST', {
      name: 'E2E Test Kameez',
      taxClass: 'textile',
      status: 'active',
      variants: [{ sku, size: 'M', color: 'Green', pricePaisa: 300000, stock: 10 }]
    });
    check('create product 201', created.status === 201, created.status);
    productId = created.json?.id ?? '';
    variantId = created.json?.variants?.[0]?.id ?? '';

    const own = await api('/products?search=' + sku);
    check('own tenant sees product', own.json?.data?.length === 1, own.json?.data?.length);

    const other = await api('/products?search=' + sku, 'GET', undefined, { 'X-Dev-Tenant-Id': OTHER });
    check('other tenant sees nothing (RLS)', other.json?.data?.length === 0, other.json?.data?.length);

    const otherLookup = await api('/barcodes/lookup?code=' + sku, 'GET', undefined, { 'X-Dev-Tenant-Id': OTHER });
    check('cross-tenant barcode lookup fails closed', otherLookup.json?.code === 'NOT_FOUND', otherLookup.json?.code);

    const ownLookup = await api('/barcodes/lookup?code=' + sku);
    check('own barcode lookup works', ownLookup.status === 200 && ownLookup.json?.variant?.sku === sku);
  }
  }});

  sections.push({ name: '2b', deps: ["2"], run: async () => {
  console.log('\n=== 2b. Catalog day-2: add-variant + stock ledger (APIDB-018) ===');
  {
    const added = await api('/products/' + productId + '/variants', 'POST', {
      sku: sku + '-L',
      size: 'L',
      color: 'Green',
      pricePaisa: 320000,
      stock: 4,
      lowStockThreshold: 2
    });
    check('add-variant 201', added.status === 201, added.status);
    check('barcode auto-assigns to SKU', added.json?.barcode === sku + '-L', added.json?.barcode);
    addedVariantId = added.json?.id ?? '';

    const dup = await api('/products/' + productId + '/variants', 'POST', { sku: sku + '-L', pricePaisa: 100 });
    check('duplicate SKU rejected 409 DUPLICATE_RESOURCE', dup.status === 409 && dup.json?.code === 'DUPLICATE_RESOURCE', [dup.status, dup.json?.code]);

    const crossTenant = await api('/products/' + productId + '/variants', 'POST', { sku: sku + '-X', pricePaisa: 100 }, { 'X-Dev-Tenant-Id': OTHER });
    check('cross-tenant add-variant fails closed (403/404)', crossTenant.status === 403 || crossTenant.status === 404, crossTenant.status);
    const ghostLookup = await api('/barcodes/lookup?code=' + sku + '-X');
    check('cross-tenant variant was not created', ghostLookup.status === 404, ghostLookup.status);

    const ghost = await api('/products/' + uuid() + '/variants', 'POST', { sku: sku + '-X', pricePaisa: 100 });
    check('add-variant to missing product 404', ghost.status === 404, ghost.status);

    const bad = await api('/products/' + productId + '/variants', 'POST', { sku: sku + '-Y', pricePaisa: -5 });
    check('negative price rejected 400 VALIDATION_ERROR', bad.status === 400 && bad.json?.code === 'VALIDATION_ERROR', [bad.status, bad.json?.code]);

    const detail = await api('/products/' + productId);
    check('product detail shows the new variant', (detail.json?.variants ?? []).some((v: { sku?: string }) => v.sku === sku + '-L'), detail.json?.variants);
    const lookup = await api('/barcodes/lookup?code=' + sku + '-L');
    check('auto barcode lookup works', lookup.status === 200 && lookup.json?.variant?.sku === sku + '-L', lookup.status);

    await api('/products/' + productId + '/variants/' + addedVariantId + '/stock/adjust', 'POST', {
      delta: 5,
      reason: 'received',
      note: '2.13 ledger check'
    });
    const ledger = await api('/stock-movements?variant=' + addedVariantId + '&page_size=10');
    check(
      'ledger lists the received movement newest-first',
      ledger.status === 200 && ledger.json?.data?.[0]?.delta === 5 && ledger.json?.data?.[0]?.reason === 'received' && ledger.json?.data?.[0]?.sku === sku + '-L',
      [ledger.status, ledger.json?.data?.[0]]
    );
    check('ledger meta.total >= 1', typeof ledger.json?.meta?.total === 'number' && ledger.json.meta.total >= 1, ledger.json?.meta);

    const future = await api('/stock-movements?variant=' + addedVariantId + '&from=2030-01-01T00:00:00Z');
    check('from-in-the-future returns empty data', future.status === 200 && Array.isArray(future.json?.data) && future.json.data.length === 0, future.json?.data);

    const otherLedger = await api('/stock-movements?variant=' + addedVariantId, 'GET', undefined, { 'X-Dev-Tenant-Id': OTHER });
    check('cross-tenant ledger read returns empty (RLS)', otherLedger.status === 200 && otherLedger.json?.data?.length === 0, otherLedger.json?.data);

    const badDate = await api('/stock-movements?from=not-a-date');
    check('malformed from rejected 400 VALIDATION_ERROR', badDate.status === 400 && badDate.json?.code === 'VALIDATION_ERROR', [badDate.status, badDate.json?.code]);
  }
  }});

  sections.push({ name: '3', deps: ["2"], run: async () => {
  console.log('\n=== 3. POS checkout (atomic + idempotent) ===');
  {
    const cart = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    const cartId = cart.json?.id ?? '';
    check('open cart 201', cart.status === 201 && !!cartId);

    await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 2 });

    // 999 exceeds stock → the add call should 409; verify cart still has qty 2
    const over = await api('/pos/carts/' + cartId + '/items', 'POST', { variantId, qty: 999 });
    check('oversell rejected 409', over.status === 409, over.status);

    await api('/pos/carts/' + cartId + '/discount', 'POST', { type: 'percent', value: 10 });
    await api('/pos/carts/' + cartId + '/customer', 'POST', { phone: '03009990000' });

    const underpay = await api('/pos/carts/' + cartId + '/checkout', 'POST', {
      payments: [{ method: 'cash', amountPaisa: 100 }]
    });
    check('underpay rejected 400', underpay.status === 400, underpay.status);

    const key = uuid();
    const co = await assertDelta(
      'checkout enqueues exactly 1 notification outbox event',
      'outbox_events',
      1,
      async () =>
        assertDelta(
          'checkout writes exactly 1 payment row',
          'payments',
          1,
          async () =>
            assertDelta(
              'checkout writes the sale stock movement (+1 ledger row, delta -2)',
              'stock_movements',
              1,
              async () =>
                api(
                  '/pos/carts/' + cartId + '/checkout',
                  'POST',
                  { payments: [{ method: 'cash', amountPaisa: 540000 }] },
                  { 'Idempotency-Key': key }
                ),
              "variant_id = '" + variantId + "' AND reason = 'sale'"
            ),
          "tenant_id = '" + TENANT + "'"
        ),
      "tenant_id = '" + TENANT + "' AND kind = 'notification'"
    );
    check('checkout 201', co.status === 201, co.status);
    orderId = co.json?.order?.id ?? '';
    invoiceId = co.json?.invoice?.id ?? '';
    orderNumber = co.json?.order?.number ?? '';
    check('totals: 2×300000 − 10% = 540000', co.json?.order?.totalPaisa === 540000, co.json?.order?.totalPaisa);

    const replay = await assertDelta(
      'idempotent replay (same cart) writes no new payment row',
      'payments',
      0,
      async () =>
        api(
          '/pos/carts/' + cartId + '/checkout',
          'POST',
          { payments: [{ method: 'cash', amountPaisa: 540000 }] },
          { 'Idempotency-Key': key }
        ),
      "tenant_id = '" + TENANT + "'"
    );
    check('idempotent replay returns same order', replay.json?.order?.number === orderNumber, replay.json?.order?.number);

    // mob-03 / 0.19: a retry that rebuilds the cart (new cartId) with the same
    // key must replay the stored receipt instead of 409 IDEMPOTENCY_KEY_REUSED.
    const cart2 = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    check('replay cart open 201', cart2.status === 201 && !!cart2.json?.id, cart2.status);
    await api('/pos/carts/' + cart2.json.id + '/items', 'POST', { variantId, qty: 2 });
    const replayNewCart = await assertDelta(
      'replay on a rebuilt cart writes no new payment row',
      'payments',
      0,
      async () =>
        api(
          '/pos/carts/' + cart2.json.id + '/checkout',
          'POST',
          { payments: [{ method: 'cash', amountPaisa: 540000 }] },
          { 'Idempotency-Key': key }
        ),
      "tenant_id = '" + TENANT + "'"
    );
    check(
      'same key + new cart replays receipt (not 409)',
      replayNewCart.status === 201 && replayNewCart.json?.order?.number === orderNumber,
      replayNewCart.status
    );

    // The read-only probe must report the committed sale.
    const probe = await api('/pos/checkout/idempotency/' + key, 'GET');
    check(
      'idempotency probe reports completed with the receipt',
      probe.status === 200 && probe.json?.status === 'completed' && probe.json?.receipt?.order?.number === orderNumber,
      probe.status
    );

    const after = await api('/products?search=' + sku);
    // APIDB-018: pin by SKU (section 2b added a second variant to the same
    // product; variants[0] order is not guaranteed across joins).
    check('stock deducted (10 → 8)', (after.json?.data?.[0]?.variants ?? []).find((v: { sku?: string }) => v.sku === sku)?.stock === 8, after.json?.data?.[0]?.variants);

    // APIDB-018: the checkout's stock decrement must appear in the ledger read.
    const saleLedger = await api('/stock-movements?variant=' + variantId + '&page_size=5');
    check(
      'ledger shows the checkout sale movement (delta -2)',
      Array.isArray(saleLedger.json?.data) &&
        saleLedger.json.data.some((m: { reason?: string; delta?: number }) => m.reason === 'sale' && m.delta === -2),
      saleLedger.json?.data
    );

    // BR-10: discounts above the threshold require a PIN-verified elevation
    // token issued by /auth/pin/verify (OTP purpose pos_sensitive).
    const pinCart = await api('/pos/carts', 'POST', { device_id: 'e2e-pin' + TENANT_NS });
    await api('/pos/carts/' + pinCart.json.id + '/items', 'POST', { variantId, qty: 1 });
    const pinPhone = '0300999' + String(1000 + Math.floor(Math.random() * 8999));
    const pinReq = await api('/auth/otp/request', 'POST', { phone: pinPhone, purpose: 'pos_sensitive' });
    check('elevation OTP requested 201', pinReq.status === 201 && !!pinReq.json?.devCode, pinReq.status);
    const pinVerify = await api('/auth/pin/verify', 'POST', {
      phone: pinPhone,
      pin: pinReq.json?.devCode,
      purpose: 'pos_sensitive'
    });
    check('elevation token issued 201', pinVerify.status === 201 && !!pinVerify.json?.elevation_token, pinVerify.status);
    const noPin = await api('/pos/carts/' + pinCart.json.id + '/discount', 'POST', { type: 'percent', value: 50 });
    check(
      'discount above threshold without PIN rejected 403',
      noPin.status === 403 && noPin.json?.code === 'PIN_REQUIRED',
      [noPin.status, noPin.json?.code]
    );
    check(
      'error is RFC7807 problem+json',
      typeof noPin.json?.type === 'string' &&
        typeof noPin.json?.title === 'string' &&
        noPin.json?.status === 403 &&
        typeof noPin.json?.instance === 'string' &&
        noPin.json?.field === 'discount',
      noPin.json
    );
    const withPin = await api(
      '/pos/carts/' + pinCart.json.id + '/discount',
      'POST',
      { type: 'percent', value: 50 },
      { 'X-Elevation-Token': pinVerify.json?.elevation_token }
    );
    check('discount above threshold with PIN applied', withPin.status === 201 && withPin.json?.discount?.value === 50, withPin.status);
    const badToken = await api(
      '/pos/carts/' + pinCart.json.id + '/discount',
      'POST',
      { type: 'percent', value: 80 },
      { 'X-Elevation-Token': 'garbage' }
    );
    check('forged elevation token rejected 403', badToken.status === 403 && badToken.json?.code === 'PIN_REQUIRED', badToken.status);
  }
  }});

  sections.push({ name: '4', deps: ["3"], run: async () => {
  console.log('\n=== 4. Orders: transitions (BR-11) ===');
  {
    const bad = await api('/orders/' + orderId + '/status', 'POST', { to: 'delivered' });
    check('confirmed → delivered rejected 409', bad.status === 409, bad.status);

    const ok1 = await api('/orders/' + orderId + '/status', 'POST', { to: 'processing' });
    // APIDB-013: /status returns 200; cs-03: shipped must go through /fulfill.
    check('legal direct transition succeeds (200)', ok1.status === 200, ok1.status);

    const genericShip = await api('/orders/' + orderId + '/status', 'POST', { to: 'shipped', tracking_no: 'E2E-TRK-1' });
    check('processing -> shipped via generic /status rejected 409 (cs-03)', genericShip.status === 409, genericShip.status);

    const ok2 = await api('/orders/' + orderId + '/fulfill', 'POST', { courier: 'tcs', tracking_no: 'E2E-TRK-1' });
    check('shipped via /fulfill succeeds (200)', ok2.status === 200 && ok2.json?.order?.status === 'shipped', ok2.json?.order?.status);

    const otherOrders = await api('/orders', 'GET', undefined, { 'X-Dev-Tenant-Id': OTHER });
    check('orders isolated per tenant', Array.isArray(otherOrders.json?.data) && !otherOrders.json.data.some((o: any) => o.id === orderId));
  }
  }});

  sections.push({ name: '5', deps: ["2", "3"], run: async () => {
  console.log('\n=== 5. Returns + Z-report ===');
  {
    // BR-12: refunds require a PIN-verified elevation token.
    const elev = await elevationToken();
    check('elevation token for returns', !!elev);
    const noPin = await api('/pos/returns', 'POST', {
      invoiceId,
      items: [{ variantId, qty: 1 }],
      refundMethod: 'cash'
    });
    check('return without PIN rejected 403', noPin.status === 403 && noPin.json?.code === 'PIN_REQUIRED', [noPin.status, noPin.json?.code]);
    const ret = await assertDelta(
      'return writes the restock movement (+1 ledger row)',
      'stock_movements',
      1,
      async () =>
        assertDelta(
          'return claws back loyalty via exactly 1 ledger row (pos_return)',
          'loyalty_ledger',
          1,
          async () =>
            api(
              '/pos/returns',
              'POST',
              {
                invoiceId,
                items: [{ variantId, qty: 1 }],
                refundMethod: 'cash'
              },
              { 'X-Elevation-Token': elev }
            ),
          "tenant_id = '" + TENANT + "' AND customer_phone = '03009990000' AND reason = 'pos_return'"
        ),
      "variant_id = '" + variantId + "' AND reason = 'return'"
    );
    check('return creates credit note', ret.status === 201 && ret.json?.restored === true, ret.json);

    const after = await api('/products?search=' + sku);
    check('stock restored (8 → 9)', after.json?.data?.[0]?.variants?.[0]?.stock === 9, after.json?.data?.[0]?.variants?.[0]?.stock);

    const z = await api('/pos/z-report');
    check('z-report aggregates the sale', z.status === 200 && z.json?.sales_count >= 1, z.json);
  }
  }});

  sections.push({ name: '6', deps: [], run: async () => {
  console.log('\n=== 6. Billing ===');
  {
    const plans = await api('/plans');
    check('plan catalogue served', plans.status === 200 && plans.json?.length >= 4, plans.json?.length);

    // dash-08: paid self-serve requests CAPTURE a payment reference as
    // 'pending_payment' (SEC-002: no entitlements until an admin verifies).
    const noRef = await api('/subscriptions/subscribe', 'POST', {
      plan_id: '10000000-0000-4000-8000-000000000003', cycle: 'monthly'
    }, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('paid subscribe without payment_ref rejected 400 PAYMENT_REF_REQUIRED',
      noRef.status === 400 && noRef.json?.code === 'PAYMENT_REF_REQUIRED', [noRef.status, noRef.json?.code]);

    const shortRef = await api('/subscriptions/subscribe', 'POST', {
      plan_id: '10000000-0000-4000-8000-000000000003', cycle: 'monthly', payment_ref: 'ab'
    }, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('paid subscribe with short payment_ref rejected 400',
      shortRef.status === 400 && shortRef.json?.code === 'PAYMENT_REF_REQUIRED', shortRef.status);

    const pendingSub = await assertDelta(
      'paid subscribe captures exactly 1 pending subscription row',
      'subscriptions',
      1,
      async () =>
        api('/subscriptions/subscribe', 'POST', {
          plan_id: '10000000-0000-4000-8000-000000000003', cycle: 'monthly', payment_ref: 'bank-ref-98765'
        }, { 'X-Dev-Tenant-Id': BILLING_TENANT }),
      "tenant_id = '" + BILLING_TENANT + "'"
    );
    check('paid self-serve captures pending_payment without entitlements',
      pendingSub.status === 201 && pendingSub.json?.status === 'pending_payment' && pendingSub.json?.paymentRef === 'bank-ref-98765',
      [pendingSub.status, pendingSub.json?.status]);

    const mePending = await api('/subscriptions/me', 'GET', undefined, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('/subscriptions/me surfaces the pending request',
      mePending.status === 200 && mePending.json?.status === 'pending_payment', mePending.status);

    // A pending request can be withdrawn without touching an active plan.
    const withdrawn = await api('/subscriptions/cancel', 'POST', { reason: 'changed mind' }, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('pending request can be cancelled', withdrawn.status === 201 && withdrawn.json?.status === 'cancelled', withdrawn.status);

    const pending2 = await api('/subscriptions/subscribe', 'POST', {
      plan_id: '10000000-0000-4000-8000-000000000003', cycle: 'monthly', payment_ref: 'bank-ref-22222'
    }, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('second pending request captured', pending2.status === 201 && pending2.json?.status === 'pending_payment', pending2.status);

    // Platform admin verifies the payment -> the plan activates.
    const verified = await api('/admin/shops/' + BILLING_TENANT + '/subscription/verify', 'POST', undefined, adminHeaders());
    check('admin verify activates the pending subscription',
      verified.status === 201 && verified.json?.status === 'active' && verified.json?.planId === '10000000-0000-4000-8000-000000000003',
      [verified.status, verified.json?.status]);

    const meActive = await api('/subscriptions/me', 'GET', undefined, { 'X-Dev-Tenant-Id': BILLING_TENANT });
    check('verified subscription is active for the tenant',
      meActive.status === 200 && meActive.json?.status === 'active', meActive.status);

    // SEC-002: the free (0-paisa) trial plan remains self-serve.
    const trialSub = await api(
      '/subscriptions/subscribe',
      'POST',
      { plan_id: '10000000-0000-4000-8000-000000000001', cycle: 'monthly' },
      { 'X-Dev-Tenant-Id': LIMIT_TENANT }
    );
    check(
      'SEC-002: free trial self-serve subscribe 201',
      trialSub.status === 201 && trialSub.json?.status === 'active',
      [trialSub.status, trialSub.json?.status]
    );

    const cancel = await api('/subscriptions/cancel', 'POST', { reason: 'e2e' });
    check('cancel works', cancel.status === 201 && cancel.json?.status === 'cancelled');

    // F-024: Free Trial caps products at 50 — the 51st creation is rejected.
    const overLimit = await api(
      '/products',
      'POST',
      {
        name: 'Over Limit Product',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: 'LIM-OVER-' + nowSuffix(), pricePaisa: 100000, stock: 1 }]
      },
      { 'X-Dev-Tenant-Id': LIMIT_TENANT }
    );
    check(
      'F-024: 51st product rejected 403 PLAN_LIMIT_EXCEEDED',
      overLimit.status === 403 && overLimit.json?.code === 'PLAN_LIMIT_EXCEEDED',
      [overLimit.status, overLimit.json?.code]
    );
  }
  }});

  sections.push({ name: '7', deps: ["3"], run: async () => {
  console.log('\n=== 7. Notifications ===');
  {
    const list = await api('/notifications');
    const hasSale = Array.isArray(list.json) && list.json.some((n: any) => n.template === 'sale_completed');
    check('sale_completed notification persisted', hasSale, list.json);
  }
  }});

  sections.push({ name: '8', deps: ["6"], run: async () => {
  console.log('\n=== 8. Admin ===');
  {
    const denied = await api('/admin/shops');
    check('non-admin blocked 403', denied.status === 403, denied.status);

    const ok = await api('/admin/shops', 'GET', undefined, adminHeaders());
    check(
      'admin can list shops (adm-09 envelope)',
      ok.status === 200 && Array.isArray(ok.json?.data) && ok.json?.meta && typeof ok.json.meta.total === 'number',
      [ok.status, ok.json?.meta]
    );

    const log = await api('/admin/audit-log', 'GET', undefined, adminHeaders());
    check(
      'audit log readable (adm-15 envelope)',
      log.status === 200 && Array.isArray(log.json?.data) && log.json.data.length > 0 && typeof log.json?.meta?.total === 'number',
      [log.status, log.json?.meta]
    );
    // adm-15: server-side action filter narrows the page.
    const filtered = await api('/admin/audit-log?action=admin.billing.dunning_run&limit=5', 'GET', undefined, adminHeaders());
    check(
      'adm-15 audit-log action filter + envelope',
      filtered.status === 200 &&
        Array.isArray(filtered.json?.data) &&
        filtered.json.data.every((r: any) => r.action === 'admin.billing.dunning_run'),
      [filtered.status, filtered.json?.data?.map((r: any) => r.action)]
    );
    // adm-09: status filter + newest-first page envelope.
    const pending = await api('/admin/shops?status=pending&limit=5', 'GET', undefined, adminHeaders());
    check(
      'adm-09 shops status filter + envelope',
      pending.status === 200 &&
        Array.isArray(pending.json?.data) &&
        pending.json.data.every((s: any) => s.status === 'pending'),
      [pending.status, pending.json?.data?.map((s: any) => s.status)]
    );
    const badCursor = await api('/admin/shops?cursor=not-a-cursor', 'GET', undefined, adminHeaders());
    check('adm-09 shops bad cursor → 400 VALIDATION_ERROR', badCursor.status === 400 && badCursor.json?.code === 'VALIDATION_ERROR', badCursor.json);
  }
  }});

  sections.push({ name: '9', deps: ["3"], run: async () => {
  console.log('\n=== 9. Storefront (public) ===');
  {
    // PERF-008: request gzip explicitly so the header assertions are
    // meaningful (undici's default accept-encoding decompresses
    // transparently); with the explicit header the body is raw gzip, so
    // only headers are asserted on this response.
    const shop = await fetch(BASE + '/s/demo-shop', { headers: { 'accept-encoding': 'gzip' } });
    check('public shop 200', shop.status === 200, shop.status);
    // PERF-008: public catalog must be compressible and cacheable.
    check('public shop gzip-encoded',
      (shop.headers.get('content-encoding') ?? '').includes('gzip'), shop.headers.get('content-encoding'));
    check('public shop Cache-Control public max-age=60',
      (shop.headers.get('cache-control') ?? '').includes('public') && (shop.headers.get('cache-control') ?? '').includes('max-age=60'),
      shop.headers.get('cache-control'));
    check('public shop has ETag', Boolean(shop.headers.get('etag')), shop.headers.get('etag'));
    check('public shop Vary includes Accept-Encoding',
      (shop.headers.get('vary') ?? '').toLowerCase().includes('accept-encoding'), shop.headers.get('vary'));
    const prods = await fetch(BASE + '/s/demo-shop/products');
    check('public products Cache-Control public max-age=60',
      (prods.headers.get('cache-control') ?? '').includes('public') && (prods.headers.get('cache-control') ?? '').includes('max-age=60'),
      prods.headers.get('cache-control'));
    const etag = shop.headers.get('etag');
    if (etag) {
      // Express emits ETags but does not honor If-None-Match itself (RFC 7232
      // conditionals are optional for servers) — the cacheable contract is
      // Cache-Control + a STABLE ETag the client can revalidate with.
      const reval = await fetch(BASE + '/s/demo-shop', { headers: { 'if-none-match': etag } });
      check('public shop re-serves with stable ETag (client can revalidate)',
        reval.status === 200 && reval.headers.get('etag') === etag,
        [reval.status, reval.headers.get('etag')]);
    }
    const anonMe = await fetch(BASE + '/storefront/me');
    check('storefront/me not public-cached',
      !(anonMe.headers.get('cache-control') ?? '').includes('public'), anonMe.headers.get('cache-control'));

    const zones = await fetch(BASE + '/s/demo-shop/zones');
    check('public zones 200 (delivery zones for checkout)', zones.status === 200, zones.status);

    // Slug-scoped: order numbers are PER-TENANT sequences, so without the
    // slug a shard-namespaced run collides with other namespaces' numbers
    // and the lookup fails closed (multi-tenant ambiguity guard).
    const track = await fetch(BASE + '/track/' + orderNumber + '?phone=03009990000&slug=' + TENANT_SLUG);
    check('public tracking of POS order (security definer)', track.status === 200, track.status);

    // cms-012 (4.24): quote returns the exact totals checkout will charge.
    const demH = { 'X-Dev-Tenant-Id': DEMO };
    const quoteProd = await api('/products', 'POST', {
      name: 'E2E Quote Kameez ' + nowSuffix(),
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: 'E2E-QUOTE-' + nowSuffix(), pricePaisa: 50000, stock: 5 }]
    }, demH);
    const quoteVariantId = quoteProd.json?.variants?.[0]?.id ?? '';
    const quote = await fetch(BASE + '/s/demo-shop/cart/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ variantId: quoteVariantId, qty: 1 }] })
    });
    const quoteJson = await quote.json();
    check('cms-012: cart quote 200 with lines and totals',
      quote.status === 200 && Array.isArray(quoteJson?.lines) && typeof quoteJson?.totalPaisa === 'number', quote.status);

    const quote404 = await fetch(BASE + '/s/demo-shop/cart/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }] })
    });
    check('cms-012: unknown variant 404', quote404.status === 404, quote404.status);

    const stale = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Quote Test', phone: '03009990098', address: 'QuoteArea' },
        payment: 'cod',
        items: [{ variantId: quoteVariantId, qty: 1 }],
        expected_total_paisa: 1
      })
    });
    const staleJson = await stale.json();
    check('cms-012: stale expected_total_paisa → 409 PRICE_CHANGED with fresh quote',
      stale.status === 409 && staleJson?.code === 'PRICE_CHANGED' && typeof staleJson?.quote?.totalPaisa === 'number',
      [stale.status, staleJson?.code]);

    const good = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Quote Test', phone: '03009990098', address: 'QuoteArea' },
        payment: 'cod',
        items: [{ variantId: quoteVariantId, qty: 1 }],
        expected_total_paisa: typeof staleJson?.quote?.totalPaisa === 'number' ? staleJson.quote.totalPaisa : undefined
      })
    });
    check('cms-012: matching expected_total_paisa → 201', good.status === 201, good.status);
  }
  }});

  sections.push({ name: '10', deps: [], run: async () => {
  console.log('\n=== 10. Marketplace discovery (P2) ===');
  {
    const res = await fetch(BASE + '/marketplace/search?q=Embroidered');
    const json = await res.json();
    check('cross-shop search finds demo product',
      res.status === 200 && Array.isArray(json) && json.length > 0, json?.length);

    const dir = await fetch(BASE + '/marketplace/shops');
    const dirJson = await dir.json();
    check('shop directory lists demo-shop',
      dir.status === 200 && Array.isArray(dirJson) && dirJson.some((s: any) => s.slug === 'demo-shop'));
    // PERF-010 (4.10): the directory is CDN-cacheable and serves the
    // trigger-maintained tenant.product_count.
    check('PERF-010: shop directory is CDN-cacheable',
      (dir.headers.get('cache-control') ?? '').includes('max-age=60'), dir.headers.get('cache-control'));
    const demoRow = dirJson.find((s: any) => s.slug === 'demo-shop');
    check('PERF-010: directory serves maintained product_count',
      typeof demoRow?.product_count === 'string' && Number(demoRow.product_count) > 0, demoRow?.product_count);

    const empty = await fetch(BASE + '/marketplace/search?q=zzz-no-such-thing');
    const emptyJson = await empty.json();
    check('no-match search returns empty', Array.isArray(emptyJson) && emptyJson.length === 0);

    // PERF-022 (4.16): max_price is a server-side SQL predicate.
    const capped = await fetch(BASE + '/marketplace/search?q=Embroidered&max_price=1');
    const cappedJson = await capped.json();
    check('marketplace max_price filters server-side (1-paisa cap returns nothing)',
      capped.status === 200 && Array.isArray(cappedJson) && cappedJson.length === 0, cappedJson?.length);
    const cappedHigh = await fetch(BASE + '/marketplace/search?q=Embroidered&max_price=99999999');
    const cappedHighJson = await cappedHigh.json();
    check('marketplace generous max_price returns the same rows as uncapped',
      cappedHigh.status === 200 && Array.isArray(cappedHighJson) && cappedHighJson.length === json.length,
      [cappedHighJson?.length, json.length]);

    // PERF-009 (4.9): keyset pagination. The full-precision `cursor` string is
    // echoed verbatim as `before` (never the ms-truncated created_at), and
    // page 2 must continue the sequence with no overlap or lost rows.
    const full = await fetch(BASE + '/marketplace/search?page_size=100');
    const fullJson = await full.json();
    if (Array.isArray(fullJson) && fullJson.length >= 6) {
      const p1 = await fetch(BASE + '/marketplace/search?page_size=3');
      const p1Json = await p1.json();
      check('keyset page 1 returns 3 rows with full-precision cursor',
        Array.isArray(p1Json) && p1Json.length === 3 && typeof p1Json[2]?.cursor === 'string' && typeof p1Json[2]?.created_at === 'string',
        p1Json?.map((r: any) => r.cursor));
      const last = p1Json[2];
      const p2 = await fetch(
        BASE + '/marketplace/search?page_size=3&before=' + encodeURIComponent(last.cursor) + '&before_id=' + last.product_id
      );
      const p2Json = await p2.json();
      check('keyset page 2 continues the sequence (rows 4-6, no overlap, no loss)',
        Array.isArray(p2Json) && p2Json.length === 3 &&
          p2Json.map((r: any) => r.product_id).join(',') === fullJson.slice(3, 6).map((r: any) => r.product_id).join(','),
        [p2Json?.map((r: any) => r.product_id), fullJson.slice(3, 6).map((r: any) => r.product_id)]);
    }
    // PERF-022: assert the SQL path (6-arg overload present in the catalog).
    const fnRows = await pgRows<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_proc WHERE proname = 'marketplace_search' AND pronargs = 6"
    );
    check('marketplace_search 6-arg overload present (migration 060 applied)', Number(fnRows[0]?.n ?? 0) >= 1, fnRows);
  }
  }});

  sections.push({ name: '11', deps: ["2", "3", "5"], run: async () => {
  console.log('\n=== 11. Loyalty points (P2) ===');
  {
    const bal = await api('/loyalty?phone=03009990000');
    const balPoints = typeof bal.json?.balance === 'number' ? bal.json.balance : 0;
    // Section 3's sale earned +54; section 5's return of one line clawed
    // back 27 (F-019) before this section runs.
    check('points on hand = base + 27 (earn 54, then −27 return clawback)',
      bal.status === 200 && balPoints === loyaltyBase + 27, balPoints);

    // Redeem what is actually available and derive every expectation from the
    // live balance so the suite also passes on a fresh DB (base 0 → 27 points).
    const redeem = Math.min(54, balPoints);
    const expectTotal = 300000 - redeem * 100;
    const expectEarn = Math.floor(expectTotal / 10000);
    const expectBalance = balPoints - redeem + expectEarn;

    const lcart = await api('/pos/carts', 'POST', { device_id: 'e2e-loyalty' + TENANT_NS });
    const lcartId = lcart.json?.id ?? '';
    await api('/pos/carts/' + lcartId + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcartId + '/customer', 'POST', { phone: '03009990000' });
    const co = await assertDelta(
      'redeem checkout writes earn + redemption ledger rows (delta 2)',
      'loyalty_ledger',
      2,
      async () =>
        api('/pos/carts/' + lcartId + '/checkout', 'POST', {
          payments: [{ method: 'cash', amountPaisa: expectTotal }],
          redeem_points: redeem
        }, { 'Idempotency-Key': uuid() }),
      "tenant_id = '" + TENANT + "' AND customer_phone = '03009990000'"
    );
    check(
      'redeem ' + redeem + ' points → total ' + expectTotal,
      co.status === 201 && co.json?.order?.totalPaisa === expectTotal,
      co.json?.order?.totalPaisa
    );

    const bal2 = await api('/loyalty?phone=03009990000');
    check('balance after redeem + earn matches expected', bal2.json?.balance === expectBalance, bal2.json?.balance);
    check('ledger history has 3 entries', Array.isArray(bal2.json?.history) && bal2.json.history.length >= 3, bal2.json?.history?.length);

    const lcart2 = await api('/pos/carts', 'POST', { device_id: 'e2e-loyalty-2' + TENANT_NS });
    const lcart2Id = lcart2.json?.id ?? '';
    await api('/pos/carts/' + lcart2Id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcart2Id + '/customer', 'POST', { phone: '03009990000' });
    const over = await assertDelta(
      'overspend checkout writes no loyalty ledger row',
      'loyalty_ledger',
      0,
      async () =>
        api('/pos/carts/' + lcart2Id + '/checkout', 'POST', {
          payments: [{ method: 'cash', amountPaisa: 1000000 }],
          redeem_points: 999999
        }, { 'Idempotency-Key': uuid() }),
      "tenant_id = '" + TENANT + "' AND customer_phone = '03009990000'"
    );
    check('overspend points rejected 409', over.status === 409, over.status);
  }
  }});

  sections.push({ name: '11b', deps: ["2"], run: async () => {
  console.log('\n=== 11b. loy-02: per-tenant loyalty config (rates, enabled, expiry) ===');
  {
    // loy-02: all calls use api() default headers (TENANT) so config writes,
    // checkouts, and reads agree on the same tenant. A fresh phone keeps the
    // new assertions independent of the existing balance arithmetic.
    const loyPhone = '03009990007';
    const cfg0 = await api('/loyalty?phone=' + loyPhone);
    check('GET /loyalty exposes default config', cfg0.status === 200 && cfg0.json?.config?.enabled === true && cfg0.json?.config?.earnDivisorPaisa === 10000 && cfg0.json?.config?.paisaPerPoint === 100 && cfg0.json?.config?.expiryDays === null, cfg0.json?.config);

    const badCfg = await api('/shop/settings', 'PATCH', { loyalty_config: { earnDivisorPaisa: 0 } });
    check('invalid loyalty_config rejected 400 INVALID_LOYALTY_CONFIG', badCfg.status === 400 && badCfg.json?.code === 'INVALID_LOYALTY_CONFIG', [badCfg.status, badCfg.json?.code]);

    const setCfg = await api('/shop/settings', 'PATCH', { loyalty_config: { enabled: true, earnDivisorPaisa: 20000, paisaPerPoint: 50, expiryDays: 7 } });
    check('PATCH loyalty_config 200 and echoed', setCfg.status === 200 && setCfg.json?.loyalty_config?.earnDivisorPaisa === 20000 && setCfg.json?.loyalty_config?.paisaPerPoint === 50, setCfg.json?.loyalty_config);

    // earn at the new rate: 300000 paisa / 20000 = 15 points
    const lcart3 = await api('/pos/carts', 'POST', { device_id: 'e2e-loy-02' + TENANT_NS });
    const lcart3Id = lcart3.json?.id ?? '';
    await api('/pos/carts/' + lcart3Id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcart3Id + '/customer', 'POST', { phone: loyPhone });
    const co3 = await api('/pos/carts/' + lcart3Id + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: 300000 }] }, { 'Idempotency-Key': uuid() });
    const bal3 = await api('/loyalty?phone=' + loyPhone);
    check('earn at configured divisor (300000/20000 = 15)', co3.status === 201 && bal3.json?.balance === 15, bal3.json?.balance);

    // redeem value at the new rate: 1 point = 50 paisa
    const lcart4 = await api('/pos/carts', 'POST', { device_id: 'e2e-loy-02b' + TENANT_NS });
    const lcart4Id = lcart4.json?.id ?? '';
    await api('/pos/carts/' + lcart4Id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcart4Id + '/customer', 'POST', { phone: loyPhone });
    const co4 = await api('/pos/carts/' + lcart4Id + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: 299500 }], redeem_points: 10 }, { 'Idempotency-Key': uuid() });
    check('redeem 10 points at 50 paisa each → total 299500', co4.status === 201 && co4.json?.order?.totalPaisa === 299500, co4.json?.order?.totalPaisa);

    // expiry: time-shift the newest earn rows into the past and confirm the
    // live balance drops (expiry-aware SQL on live Postgres)
    await pg("UPDATE loyalty_ledger SET expires_at = now() - interval '1 day' WHERE tenant_id = $1::uuid AND customer_phone = $2 AND reason = 'earn_order'", [TENANT, loyPhone]);
    const balExp = await api('/loyalty?phone=' + loyPhone);
    check('expired earn rows stop counting toward balance (0)', balExp.status === 200 && balExp.json?.balance === 0, balExp.json?.balance);

    // disabled program: redeem rejected, earn no-op
    const offCfg = await api('/shop/settings', 'PATCH', { loyalty_config: { enabled: false, earnDivisorPaisa: 10000, paisaPerPoint: 100, expiryDays: null } });
    check('loyalty disabled via config', offCfg.status === 200 && offCfg.json?.loyalty_config?.enabled === false, offCfg.json?.loyalty_config);
    const lcart5 = await api('/pos/carts', 'POST', { device_id: 'e2e-loy-02c' + TENANT_NS });
    const lcart5Id = lcart5.json?.id ?? '';
    await api('/pos/carts/' + lcart5Id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcart5Id + '/customer', 'POST', { phone: loyPhone });
    const co5 = await api('/pos/carts/' + lcart5Id + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: 300000 }], redeem_points: 1 }, { 'Idempotency-Key': uuid() });
    check('redeem rejected while loyalty disabled (400 LOYALTY_DISABLED)', co5.status === 400 && co5.json?.code === 'LOYALTY_DISABLED', [co5.status, co5.json?.code]);

    // restore defaults so later sections keep their assumptions
    const restore = await api('/shop/settings', 'PATCH', { loyalty_config: { enabled: true, earnDivisorPaisa: 10000, paisaPerPoint: 100, expiryDays: null } });
    check('loyalty config restored to defaults', restore.status === 200 && restore.json?.loyalty_config?.enabled === true && restore.json?.loyalty_config?.earnDivisorPaisa === 10000, restore.json?.loyalty_config);
  }
  }});

  sections.push({ name: '11c', deps: [], run: async () => {
  console.log('\n=== 11c. Storefront loyalty redemption (loy-04) ===');
  {
    // Review fixes: taxClass 'zero' keeps the arithmetic clean (std adds 17%),
    // and every api() call carries DEMO headers so the earn/balance reads
    // agree with the demo-shop storefront tenant.
    const demH = { 'X-Dev-Tenant-Id': DEMO };
    // Per-run phone: the fixed-phone balance accumulated across reruns.
    const loyPhone = '0300999' + String(1000 + Math.floor(Math.random() * 8999));
    const loySku = 'E2E-SFLOY-' + nowSuffix();
    // A zero-charge zone keeps the grand total exactly Rs 1,000 (no shipping
    // surprise — the demo shop's default zone charged 4500).
    const loyZone = await api(
      '/shipping/zones',
      'POST',
      { city: 'LoyZone', areas: ['LoyArea'], charge_paisa: 0, delivery_days: 1 },
      demH
    );
    const loyZoneId = loyZone.json?.id ?? '';
    const loyProd = await api(
      '/products',
      'POST',
      { name: 'E2E Storefront Loyalty Product', taxClass: 'zero', status: 'active', variants: [{ sku: loySku, pricePaisa: 100000, stock: 5 }] },
      demH
    );
    const loyVariant = loyProd.json?.variants?.[0]?.id ?? '';
    // Earn: a POS sale of the Rs 1000 variant awards 10 points.
    const earnCart = await api('/pos/carts', 'POST', { device_id: 'e2e-sf-loy-earn' + TENANT_NS }, demH);
    await api('/pos/carts/' + earnCart.json?.id + '/items', 'POST', { variantId: loyVariant, qty: 1 }, demH);
    await api('/pos/carts/' + earnCart.json?.id + '/customer', 'POST', { phone: loyPhone }, demH);
    const earnCo = await api('/pos/carts/' + earnCart.json?.id + '/checkout', 'POST', {
      payments: [{ method: 'cash', amountPaisa: 100000 }]
    }, { ...demH, 'Idempotency-Key': uuid() });
    check('loy-04: earn sale succeeded (10 pts)', earnCo.status === 201, earnCo.status);

    // Redemption requires the verified customer session (review fix #8):
    // obtain a customer token via the dev-code OTP flow first.
    const otpReq = await fetch(BASE + '/storefront/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'demo-shop', phone: loyPhone })
    });
    const otpReqJson = await otpReq.json().catch(() => ({}));
    const otpVerify = await fetch(BASE + '/storefront/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'demo-shop', phone: loyPhone, code: otpReqJson.dev_code ?? '123456' })
    });
    const otpVerifyJson = await otpVerify.json().catch(() => ({}));
    check('loy-04: customer session issued for the OTP phone', otpVerify.status === 201 && typeof otpVerifyJson.access_token === 'string', otpVerify.status);

    // Storefront COD checkout redeeming 5 of the 10 points, authorized.
    const sfCo = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + otpVerifyJson.access_token
      },
      body: JSON.stringify({
        customer: { name: 'Loyal SF', phone: loyPhone, address: 'LoyArea' },
        payment: 'cod',
        zone_id: loyZoneId,
        items: [{ variantId: loyVariant, qty: 1 }],
        redeem_points: 5
      })
    });
    const sfJson = await sfCo.json();
    // 5 points x 100 paisa = 500 paisa off Rs 1,000 (zero tax, zero shipping).
    check('loy-04: storefront redeem 5 pts -> total 99500', sfCo.status === 201 && sfJson?.order?.totalPaisa === 99500, [sfCo.status, sfJson?.order?.totalPaisa]);
    const sfOrder = await api('/orders/' + encodeURIComponent(sfJson?.order?.id ?? ''), 'GET', undefined, demH);
    check('loy-04: loyalty_redeemed_paisa persisted (500)', sfOrder.json?.loyaltyRedeemedPaisa === 500, sfOrder.json?.loyaltyRedeemedPaisa);
    const loyBal = await api('/loyalty?phone=' + loyPhone, 'GET', undefined, demH);
    check('loy-04: balance after redeem is 5 (COD earns nothing yet)', loyBal.json?.balance === 5, loyBal.json?.balance);

    // Unauthenticated redemption is rejected (review fix #8).
    const anonCo = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Thief', phone: loyPhone, address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: loyVariant, qty: 1 }],
        redeem_points: 5
      })
    });
    const anonJson = await anonCo.json().catch(() => ({}));
    check('loy-04: guest redemption rejected (401/403)', anonCo.status === 401 || anonCo.status === 403, anonCo.status);

    // Overspend: balance check rejects with 409 INSUFFICIENT_POINTS.
    const overR = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + otpVerifyJson.access_token
      },
      body: JSON.stringify({
        customer: { name: 'Loyal SF', phone: loyPhone, address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: loyVariant, qty: 1 }],
        redeem_points: 999999
      })
    });
    const overJson = await overR.json();
    check('loy-04: storefront overspend rejected 409 INSUFFICIENT_POINTS', overR.status === 409 && overJson?.code === 'INSUFFICIENT_POINTS', overR.status);
  }
  }});

  sections.push({ name: '12', deps: ["2"], run: async () => {
  console.log('\n=== 12. Public API keys + signed webhooks (P2) ===');
  {
    // Local receiver for webhook deliveries
    const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
    const receiver = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const port = (receiver.address() as { port: number }).port;

    // API key lifecycle
    const key = await api('/api-keys', 'POST', { name: 'e2e-key' });
    check('api key created (plain key returned once)', key.status === 201 && typeof key.json?.api_key === 'string', key.status);
    const plainKey: string = key.json?.api_key ?? '';

    const pubOk = await fetch(BASE + '/pub/v1/products?search=' + sku, {
      headers: { 'X-Api-Key': plainKey }
    });
    const pubJson = await pubOk.json();
    check('public API lists tenant products with key',
      pubOk.status === 200 && Array.isArray(pubJson?.data) && pubJson.data.length === 1, pubOk.status);

    const pubBad = await fetch(BASE + '/pub/v1/products', { headers: { 'X-Api-Key': 'cm_wrong-key' } });
    check('wrong key rejected 401', pubBad.status === 401, pubBad.status);

    const pubOrders = await fetch(BASE + '/pub/v1/orders?page=1&page_size=5', {
      headers: { 'X-Api-Key': plainKey }
    });
    const pubOrdersJson = await pubOrders.json();
    check('APIDB-010: public API orders return the {data,total,meta} envelope',
      pubOrders.status === 200 &&
        Array.isArray(pubOrdersJson?.data) &&
        typeof pubOrdersJson?.total === 'number' &&
        pubOrdersJson?.meta?.page === 1 &&
        pubOrdersJson?.meta?.page_size === 5 &&
        pubOrdersJson?.meta?.total === pubOrdersJson?.total &&
        pubOrdersJson?.meta?.total >= pubOrdersJson?.data?.length,
      pubOrders.status);

    // Webhook registration + signed delivery on order.created
    const wh = await api('/webhooks', 'POST', { url: 'http://127.0.0.1:' + port + '/hook' });
    check('webhook registered (secret returned once)', wh.status === 201 && typeof wh.json?.secret === 'string', wh.status);
    const secret: string = wh.json?.secret ?? '';

    // DNS pinning: dev loopback URLs are exempt and store no pinned IPs.
    const pgReadWebhook = async (sql: string, params: unknown[] = []): Promise<any[]> => {
      const pgc = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
      await pgc.connect();
      try {
        return (await pgc.query(sql, params)).rows;
      } finally {
        await pgc.end();
      }
    };
    const pinRows = await pgReadWebhook(
      'SELECT pinned_ips FROM webhook_endpoints WHERE url = $1',
      ['http://127.0.0.1:' + port + '/hook']
    );
    check('dev loopback webhook stores no pinned_ips', pinRows.length === 1 && pinRows[0].pinned_ips === null, pinRows.length);

    const wcart = await api('/pos/carts', 'POST', { device_id: 'e2e-webhook' + TENANT_NS });
    const wcartId = wcart.json?.id ?? '';
    await api('/pos/carts/' + wcartId + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + wcartId + '/checkout', 'POST',
      { payments: [{ method: 'cash', amountPaisa: 300000 }] },
      { 'Idempotency-Key': uuid() });

    // Poll for delivery up to 15s instead of a fixed sleep (audit: timing flake).
    const deadline = Date.now() + 15000;
    let delivery = received.find((d) => d.headers['x-cm-event'] === 'order.created');
    while (!delivery && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
      delivery = received.find((d) => d.headers['x-cm-event'] === 'order.created');
    }
    check('webhook delivered with X-CM-Event', !!delivery, received.length);
    if (delivery && secret) {
      // APIDB-014 contract v1: payload carries tenant_slug (+ additive
      // tenant_id/v) and X-CM-Signature is t=<unix-seconds>,v1=<HMAC over
      // "t.body"> with a 300s replay-tolerance window.
      const parsed = JSON.parse(delivery.body);
      check('payload has event + data', parsed.event === 'order.created' && !!parsed.data?.order);
      check('payload carries tenant_slug = shop slug and additive tenant_id/v',
        parsed.tenant_slug === TENANT_SLUG && parsed.tenant_id === TENANT && parsed.v === 1, parsed);
      const sigHeader = typeof delivery.headers['x-cm-signature'] === 'string'
        ? delivery.headers['x-cm-signature'] : '';
      const sigMatch = sigHeader.match(/^t=(\d+),v1=([0-9a-f]{64})$/);
      check('signature uses t=,v1= format', !!sigMatch, sigHeader);
      if (sigMatch) {
        const t = Number(sigMatch[1]);
        const expectedV1 = createHmac('sha256', secret).update(t + '.' + delivery.body).digest('hex');
        check('v1 verifies HMAC over t.body', sigMatch[2] === expectedV1);
        check('signature timestamp is fresh (<= 300s)',
          Math.abs(Math.floor(Date.now() / 1000) - t) <= 300, t);
      }
    }

    // APIDB-014: 20 consecutive failures disable the endpoint and alert the
    // owner (in-app notification + durable audit row). Seed 19 failures so a
    // single failed delivery crosses the threshold (no 8-retry backoff wait).
    const failingReceiver = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(500);
        res.end('boom');
      });
    });
    await new Promise<void>((resolve) => failingReceiver.listen(0, '127.0.0.1', resolve));
    const failingPort = (failingReceiver.address() as { port: number }).port;
    const failingUrl = 'http://127.0.0.1:' + failingPort + '/hook';
    const whFail = await api('/webhooks', 'POST', { url: failingUrl });
    check('failing webhook registered', whFail.status === 201, whFail.status);
    await pgReadWebhook('UPDATE webhook_endpoints SET consecutive_failures = 19 WHERE url = $1', [failingUrl]);
    const wcart2 = await api('/pos/carts', 'POST', { device_id: 'e2e-webhook-disable' + TENANT_NS });
    await api('/pos/carts/' + wcart2.json?.id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + wcart2.json?.id + '/checkout', 'POST',
      { payments: [{ method: 'cash', amountPaisa: 300000 }] },
      { 'Idempotency-Key': uuid() });

    const disableDeadline = Date.now() + 20000;
    let disRow: { active: boolean; consecutive_failures: number }[] = [];
    while (Date.now() < disableDeadline) {
      disRow = await pgReadWebhook(
        'SELECT active, consecutive_failures FROM webhook_endpoints WHERE url = $1',
        [failingUrl]
      );
      if (disRow.length === 1 && disRow[0].active === false) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    check('endpoint auto-disabled at 20 consecutive failures',
      disRow.length === 1 && disRow[0].active === false && disRow[0].consecutive_failures >= 20, disRow);

    // Review fix: poll — the notification is sent asynchronously after the
    // disable transaction commits, so a single-shot GET can race it.
    const notifDeadline = Date.now() + 10000;
    let disabledNotif: { json?: any[] } = { json: [] };
    while (Date.now() < notifDeadline) {
      disabledNotif = await api('/notifications?limit=20');
      if (Array.isArray(disabledNotif.json) &&
        disabledNotif.json.some((n: any) => n.template === 'webhook_disabled' && (n.payload?.url ?? '').includes(String(failingPort)))) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const hasDisabledAlert = Array.isArray(disabledNotif.json) &&
      disabledNotif.json.some((n: any) => n.template === 'webhook_disabled' && (n.payload?.url ?? '').includes(String(failingPort)));
    check('owner gets in-app webhook_disabled notification', hasDisabledAlert, disabledNotif.json);

    const whList = await api('/webhooks');
    const failingEp = Array.isArray(whList.json) ? whList.json.find((e: any) => e.url === failingUrl) : undefined;
    if (failingEp?.id) {
      const auditDeadline = Date.now() + 10000;
      let auditRows: { action: string }[] = [];
      while (Date.now() < auditDeadline) {
        auditRows = await pgReadWebhook(
          "SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'webhook.disable' AND resource = $2",
          [TENANT, 'webhook/' + failingEp.id]
        );
        if (auditRows.length > 0) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      check('webhook.disable audit row recorded', auditRows.length === 1, auditRows.length);
      await api('/webhooks/' + failingEp.id, 'DELETE');
    }
    // Hygiene: deactivate the good endpoint too, so later order-creating
    // sections never feed a closed receiver and pile up failure counts.
    // Review fix: match the exact URL (port-substring collisions).
    const goodEp = Array.isArray(whList.json)
      ? whList.json.find((e: any) => e.url === 'http://127.0.0.1:' + port + '/hook')
      : undefined;
    if (goodEp?.id) await api('/webhooks/' + goodEp.id, 'DELETE');

    failingReceiver.close();

    receiver.close();
  }
  }});

  sections.push({ name: '13', deps: [], run: async () => {
  console.log('\n=== 13. Security regression (P0 fixes) ===');
  {
    // SEC-01: OTP verify must not mint tenant-scoped tokens from the body.
    const otpReq = await fetch(BASE + '/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '03007778888', purpose: 'login' })
    });
    const otpReqJson = await otpReq.json();
    const forged = await fetch(BASE + '/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '03007778888',
        purpose: 'login',
        code: String(otpReqJson?.devCode ?? ''),
        tenantId: TENANT
      })
    });
    const forgedJson = await forged.json();
    const forgedAccess = await fetch(BASE + '/products', {
      headers: { Authorization: 'Bearer ' + (forgedJson?.access_token ?? '') }
    });
    check('OTP body tenantId cannot forge tenant access (403)', forgedAccess.status === 403, forgedAccess.status);

    // SEC-02: storefront checkout idempotency (same key → same order, single
    // stock deduction).
    const idemSku = 'E2E-IDEM-' + nowSuffix();
    const idemProd = await api(
      '/products',
      'POST',
      { name: 'E2E Idempotency Product', status: 'active', variants: [{ sku: idemSku, pricePaisa: 100000, stock: 5 }] },
      { 'X-Dev-Tenant-Id': DEMO }
    );
    const idemVariant = idemProd.json?.variants?.[0]?.id ?? '';
    const idemBody = {
      customer: { name: 'Test', phone: '03008889999', address: 'Lahore' },
      payment: 'cod',
      items: [{ variantId: idemVariant, qty: 1 }]
    };
    const idemKey = uuid();
    const idemR1 = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify(idemBody)
    });
    const idemR2 = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idemKey },
      body: JSON.stringify(idemBody)
    });
    const idemJ1 = await idemR1.json();
    const idemJ2 = await idemR2.json();
    check(
      'storefront checkout idempotent (same order number)',
      idemJ1?.order?.number === idemJ2?.order?.number,
      [idemJ1?.order?.number, idemJ2?.order?.number]
    );
    // F-035-TOKEN: unguessable per-order tracking token in the checkout response.
    check(
      'storefront checkout returns a 32-char trackingToken',
      typeof idemJ1?.trackingToken === 'string' && idemJ1.trackingToken.length >= 16,
      idemJ1?.trackingToken
    );
    check(
      'trackUrl points at the customer-facing track page (SYS3-WEB-004)',
      typeof idemJ1?.trackUrl === 'string' && idemJ1.trackUrl.startsWith('/track?t=') && idemJ1.trackUrl.includes(idemJ1?.trackingToken),
      idemJ1?.trackUrl
    );
    const tokTrack = await fetch(BASE + '/track/by-token/' + encodeURIComponent(idemJ1?.trackingToken ?? ''));
    const tokJson = await tokTrack.json().catch(() => ({}));
    check(
      'token tracking resolves the same order (no phone needed)',
      tokTrack.status === 200 && tokJson?.number === idemJ1?.order?.number,
      tokTrack.status
    );
    // trackingNo is null until fulfillment, so assert presence + absence of
    // the old snake_case key rather than a string value.
    check(
      'token track returns camelCase fields',
      'trackingNo' in (tokJson ?? {}) && tokJson?.tracking_no === undefined,
      tokJson
    );
    const badTok = await fetch(BASE + '/track/by-token/00000000000000000000000000000000');
    check('unknown tracking token rejected 404', badTok.status === 404, badTok.status);
    const idemStock = (await api('/products?search=' + idemSku + '&page_size=100', 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    check('idempotent replay deducts stock once (4)', idemStock === 4, idemStock);

    // cs-11: prepaid was removed from the storefront contract (no client or
    // live gateway implements it) — it now fails DTO validation (400).
    const prepaid = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'T', phone: '03009997777', address: 'Lahore' },
        payment: 'prepaid',
        items: [{ variantId: idemVariant, qty: 1 }]
      })
    });
    const prepaidJson = await prepaid.json();
    check(
      'prepaid checkout rejected by validation (removed from contract)',
      prepaid.status === 400 && prepaidJson?.code === 'VALIDATION_ERROR',
      [prepaid.status, prepaidJson?.code]
    );

    // cs-07: address-less and too-short checkout payloads are rejected by DTO
    // validation before any stock or order side effect (400 VALIDATION_ERROR).
    const noAddr = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Test', phone: '03009995555' },
        payment: 'cod',
        items: [{ variantId: idemVariant, qty: 1 }]
      })
    });
    const noAddrJson = await noAddr.json();
    check('cs-07: checkout without address rejected 400 VALIDATION_ERROR', noAddr.status === 400 && noAddrJson?.code === 'VALIDATION_ERROR', [noAddr.status, noAddrJson?.code]);
    const shortAddr = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Test', phone: '03009995555', address: 'ab' },
        payment: 'cod',
        items: [{ variantId: idemVariant, qty: 1 }]
      })
    });
    const shortAddrJson = await shortAddr.json();
    check('cs-07: 2-char address rejected 400 VALIDATION_ERROR', shortAddr.status === 400 && shortAddrJson?.code === 'VALIDATION_ERROR', [shortAddr.status, shortAddrJson?.code]);

    // T9: cancelling an order restores stock atomically.
    const cancelR = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Test', phone: '03009996666', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: idemVariant, qty: 1 }]
      })
    });
    const cancelJson = await cancelR.json();
    const cancelOrderId = cancelJson?.order?.id ?? '';
    const stockBefore = (await api('/products?search=' + idemSku + '&page_size=100', 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    const cancelled = await api('/orders/' + cancelOrderId + '/status', 'POST', { to: 'cancelled' }, { 'X-Dev-Tenant-Id': DEMO });
    const stockAfter = (await api('/products?search=' + idemSku + '&page_size=100', 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    check('cancellation restores stock', cancelled.status === 200 && stockAfter === stockBefore + 1, {
      status: cancelled.status,
      stockBefore,
      stockAfter
    });

    // T9: returns can never exceed the sold quantity.
    const retSku = 'E2E-RET-' + nowSuffix();
    const retProd = await api('/products', 'POST', {
      name: 'E2E Return Product',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: retSku, pricePaisa: 200000, stock: 10 }]
    });
    const retVariant = retProd.json?.variants?.[0]?.id ?? '';
    const retCart = await api('/pos/carts', 'POST', { device_id: 'e2e-return-bound' + TENANT_NS });
    await api('/pos/carts/' + retCart.json.id + '/items', 'POST', { variantId: retVariant, qty: 2 });
    const retCo = await api(
      '/pos/carts/' + retCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 400000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const retInvoice = retCo.json?.invoice?.id ?? '';
    const elevRet = await elevationToken();
    check('elevation token for return-boundary checks', !!elevRet);
    const over = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId: retInvoice,
        items: [{ variantId: retVariant, qty: 3 }],
        refundMethod: 'cash'
      },
      { 'X-Elevation-Token': elevRet }
    );
    check('return above sold qty rejected 409', over.status === 409, over.status);
    const ret1 = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId: retInvoice,
        items: [{ variantId: retVariant, qty: 2 }],
        refundMethod: 'cash'
      },
      { 'X-Elevation-Token': elevRet }
    );
    const ret2 = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId: retInvoice,
        items: [{ variantId: retVariant, qty: 1 }],
        refundMethod: 'cash'
      },
      { 'X-Elevation-Token': elevRet }
    );
    check('second return of the same line rejected 409', ret1.status === 201 && ret2.status === 409, [ret1.status, ret2.status]);

    // T7: suspended tenants are rejected before any handler runs.
    await pg('UPDATE tenants SET status = $1 WHERE id = $2', ['suspended', TENANT]);
    const suspended = await api('/products');
    await pg('UPDATE tenants SET status = $1 WHERE id = $2', ['approved', TENANT]);
    const reactivated = await api('/products');
    check('suspended tenant blocked 403', suspended.status === 403, suspended.status);
    check('reactivated tenant works again', reactivated.status === 200, reactivated.status);
  }
  }});

  sections.push({ name: '14', deps: [], run: async () => {
  console.log('\n=== 14. Second-pass regressions (H-01..H-04, M-02..M-08) ===');
  {
    // H-01: amount discounts use paisa end-to-end (mobile-equivalent payload).
    const amtSku = 'E2E-AMT-' + nowSuffix();
    const amtProd = await api('/products', 'POST', {
      name: 'E2E Amount Discount',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: amtSku, pricePaisa: 300000, stock: 10 }]
    });
    const amtVariant = amtProd.json?.variants?.[0]?.id ?? '';
    const amtCart = await api('/pos/carts', 'POST', { device_id: 'e2e-amount-disc' + TENANT_NS });
    await api('/pos/carts/' + amtCart.json.id + '/items', 'POST', { variantId: amtVariant, qty: 1 });
    // 100000 paisa on a 300000 subtotal exceeds the 20% threshold → PIN required.
    const noPinAmt = await api('/pos/carts/' + amtCart.json.id + '/discount', 'POST', { type: 'amount', value: 100000 });
    check(
      'amount discount above threshold requires PIN (403)',
      noPinAmt.status === 403 && noPinAmt.json?.code === 'PIN_REQUIRED',
      [noPinAmt.status, noPinAmt.json?.code]
    );
    const smallAmt = await api('/pos/carts/' + amtCart.json.id + '/discount', 'POST', { type: 'amount', value: 10000 });
    check('small amount discount below threshold needs no PIN', smallAmt.status === 201, smallAmt.status);
    const amtElev = await elevationToken();
    check('elevation token for amount discount', !!amtElev);
    await api(
      '/pos/carts/' + amtCart.json.id + '/discount',
      'POST',
      { type: 'amount', value: 100000 },
      { 'X-Elevation-Token': amtElev }
    );
    const amtCo = await api(
      '/pos/carts/' + amtCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 200000 }] },
      { 'Idempotency-Key': uuid() }
    );
    check(
      'amount discount in paisa: 300000 − 100000 = 200000',
      amtCo.status === 201 && amtCo.json?.order?.totalPaisa === 200000,
      [amtCo.status, amtCo.json?.order?.totalPaisa]
    );

    // M-08: product search matches barcodes, not just name/SKU.
    const byBarcode = await api(
      '/products?search=8964001234567',
      'GET',
      undefined,
      { 'X-Dev-Tenant-Id': DEMO }
    );
    check(
      'search finds variant by EAN-13 barcode',
      byBarcode.json?.data?.some((p: { variants?: { barcode?: string }[] }) =>
        (p.variants ?? []).some((v) => v.barcode === '8964001234567')
      ),
      byBarcode.json?.data?.length
    );

    // H-03: storefront resolves shops from the tenants table.
    const e2eShop = await fetch(BASE + '/s/' + TENANT_SLUG);
    check('DB-driven storefront serves e2e-shop', e2eShop.status === 200, e2eShop.status);

    // M-04: unknown delivery zone is rejected, not silently free.
    const demoProducts = await api('/products?status=active', 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO });
    const demoVariant = demoProducts.json?.data?.[0]?.variants?.[0]?.id ?? '';
    const badZone = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'T', phone: '03009994444', address: 'Lahore' },
        payment: 'cod',
        zone_id: '99999999-9999-4999-8999-999999999999',
        items: [{ variantId: demoVariant, qty: 1 }]
      })
    });
    const badZoneJson = await badZone.json();
    check('unknown zone rejected 400 ZONE_NOT_FOUND', badZone.status === 400 && badZoneJson?.code === 'ZONE_NOT_FOUND', [badZone.status, badZoneJson?.code]);

    // H-02: admin lifecycle persists to the tenants table and is enforced.
    const suspended2 = await api('/admin/shops/' + TENANT + '/suspend', 'POST', undefined, adminHeaders());
    check('admin suspend persists (returns suspended)', suspended2.status === 201 && suspended2.json?.status === 'suspended', suspended2.json);
    const dbStatus = await (async () => {
      const client = new Client({ connectionString: DATABASE_URL });
      await client.connect();
      try {
        const r = await client.query('SELECT status::text AS s FROM tenants WHERE id = $1', [TENANT]);
        return r.rows[0]?.s;
      } finally {
        await client.end();
      }
    })();
    check('DB tenant status is suspended', dbStatus === 'suspended', dbStatus);
    const blocked2 = await api('/products');
    const react2 = await api('/admin/shops/' + TENANT + '/reactivate', 'POST', undefined, adminHeaders());
    check('admin suspension blocks API (403)', blocked2.status === 403, blocked2.status);
    const unblocked = await api('/products');
    check('admin reactivation restores access', react2.status === 201 && unblocked.status === 200, [react2.status, unblocked.status]);

    // BR-03: support-session mints a one-time code; the dashboard exchanges
    // it for the scoped JWT (adm-06 — the token never leaves the console).
    const session = await api('/admin/shops/' + TENANT + '/support-session', 'POST', { reason: 'e2e support' }, adminHeaders());
    const supportCode = session.json?.code ?? '';
    const exchanged = await api('/admin/support-session/exchange', 'POST', { code: supportCode });
    const scoped = exchanged.json?.scoped_token ?? '';
    const scopedAccess = await fetch(BASE + '/products', { headers: { Authorization: 'Bearer ' + scoped } });
    check('support-session token accesses target tenant', scopedAccess.status === 200, scopedAccess.status);
    const secondExchange = await api('/admin/support-session/exchange', 'POST', { code: supportCode });
    check(
      'support code is one-time (400 SUPPORT_CODE_INVALID)',
      secondExchange.status === 400 && secondExchange.json?.code === 'SUPPORT_CODE_INVALID',
      [secondExchange.status, secondExchange.json?.code]
    );

    // adm-25: GET /admin/shops/{id} full record (owner contact + counts).
    const demoDetail = await api('/admin/shops/' + DEMO, 'GET', undefined, adminHeaders());
    check(
      'GET /admin/shops/{id} returns slug, owner contact and section counts',
      demoDetail.status === 200 &&
        demoDetail.json?.slug === 'demo-shop' &&
        demoDetail.json?.owner?.phone === '+923001112222' &&
        typeof demoDetail.json?.counts?.products === 'number' &&
        typeof demoDetail.json?.counts?.orders === 'number' &&
        typeof demoDetail.json?.counts?.invoices === 'number' &&
        typeof demoDetail.json?.counts?.customers === 'number' &&
        demoDetail.json?.counts?.products >= 2,
      [demoDetail.status, demoDetail.json?.slug, demoDetail.json?.owner, demoDetail.json?.counts]
    );
    // NB: not the dunning-scratch tenant (99999999-…-999999999999) which the
    // dunning e2e leaves behind on dev DBs — this id is never seeded.
    const missingShop = await api('/admin/shops/99999999-9999-4999-8999-eeeeeeeeeeee', 'GET', undefined, adminHeaders());
    check('GET /admin/shops/{id} unknown id → 404', missingShop.status === 404, missingShop.status);
    const noAdmin = await api('/admin/shops/' + DEMO, 'GET', undefined, { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER });
    check('GET /admin/shops/{id} non-admin → 403', noAdmin.status === 403, noAdmin.status);
  }
  }});

  sections.push({ name: '15', deps: [], run: async () => {
  console.log('\n=== 15. Pagination + COD reconciliation (M-14, M-20) ===');
  {
    const pageRes = await api('/orders?page=1&page_size=2');
    check(
      'orders pagination envelope',
      pageRes.status === 200 && Array.isArray(pageRes.json?.data) && pageRes.json.data.length <= 2 && typeof pageRes.json?.meta?.total === 'number',
      [pageRes.status, pageRes.json?.data?.length, pageRes.json?.meta?.total]
    );

    const custRes = await api('/customers?page=1&page_size=5');
    check(
      'customers pagination envelope',
      custRes.status === 200 && Array.isArray(custRes.json?.data) && typeof custRes.json?.meta?.total === 'number',
      custRes.status
    );

    // M-20: COD delivery records the collected amount and caps it at the total.
    const codSku = 'E2E-COD-' + nowSuffix();
    const codProd = await api(
      '/products',
      'POST',
      { name: 'E2E COD', taxClass: 'zero', status: 'active', variants: [{ sku: codSku, pricePaisa: 100000, stock: 5 }] },
      { 'X-Dev-Tenant-Id': DEMO }
    );
    const codVariant = codProd.json?.variants?.[0]?.id ?? '';
    const makeCodOrder = async (phone: string): Promise<string> => {
      const res = await fetch(BASE + '/s/demo-shop/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: { name: 'C', phone, address: 'Lahore' },
          payment: 'cod',
          items: [{ variantId: codVariant, qty: 1 }]
        })
      });
      const json = await res.json();
      return json?.order?.id ?? '';
    };
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const codOrderId = await makeCodOrder('03008881111');
    await api('/orders/' + codOrderId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    await api('/orders/' + codOrderId + '/status', 'POST', { to: 'processing' }, demHeaders);
    const ful = await api('/orders/' + codOrderId + '/fulfill', 'POST', { courier: 'tcs', tracking_no: 'E2E-TRK-COD' }, demHeaders);
    check('fulfill COD order', ful.status === 200, ful.status);
    const codDel = await api('/orders/' + codOrderId + '/cod-delivered', 'POST', { cod_amount_paisa: 100000 }, demHeaders);
    check(
      'cod-delivered records paid amount',
      codDel.status === 200 && codDel.json?.order?.paidPaisa === 100000,
      [codDel.status, codDel.json?.order?.paidPaisa]
    );

    const overId = await makeCodOrder('03008882222');
    await api('/orders/' + overId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    await api('/orders/' + overId + '/status', 'POST', { to: 'processing' }, demHeaders);
    await api('/orders/' + overId + '/fulfill', 'POST', { courier: 'tcs', tracking_no: 'E2E-TRK-COD2' }, demHeaders);
    const codBad = await api('/orders/' + overId + '/cod-delivered', 'POST', { cod_amount_paisa: 999999999 }, demHeaders);
    check('COD over total rejected 400', codBad.status === 400 && codBad.json?.code === 'COD_EXCEEDS_TOTAL', [codBad.status, codBad.json?.code]);
  }
  }});

  sections.push({ name: '16', deps: [], run: async () => {
  console.log('\n=== 16. BR-10/BR-12: invoice void + negative stock PIN override ===');
  {
    const elev = await elevationToken();
    check('elevation token acquired', !!elev);
    const hdr = { 'X-Elevation-Token': elev };

    // FR-INV-004: invoice void is PIN-gated and audited.
    const voidSku = 'E2E-VOID-' + nowSuffix();
    const voidProd = await api('/products', 'POST', {
      name: 'E2E Void',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: voidSku, pricePaisa: 100000, stock: 10 }]
    });
    const voidVariant = voidProd.json?.variants?.[0]?.id ?? '';
    const voidCart = await api('/pos/carts', 'POST', { device_id: 'e2e-void' + TENANT_NS });
    await api('/pos/carts/' + voidCart.json.id + '/items', 'POST', { variantId: voidVariant, qty: 1 });
    const voidCo = await api(
      '/pos/carts/' + voidCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 100000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const voidInvoice = voidCo.json?.invoice?.id ?? '';
    const voidNoPin = await api('/invoices/' + voidInvoice + '/void', 'POST', { reason: 'e2e' });
    check(
      'invoice void without PIN rejected 403',
      voidNoPin.status === 403 && voidNoPin.json?.code === 'PIN_REQUIRED',
      [voidNoPin.status, voidNoPin.json?.code]
    );
    const voidOk = await api('/invoices/' + voidInvoice + '/void', 'POST', { reason: 'e2e' }, hdr);
    check('invoice void with PIN 201', voidOk.status === 201, voidOk.status);
    const voidAgain = await api('/invoices/' + voidInvoice + '/void', 'POST', { reason: 'e2e' }, hdr);
    check('double void rejected 409', voidAgain.status === 409, voidAgain.status);

    // BR-05: negative stock requires the explicit flag + PIN.
    const negSku = 'E2E-NEG-' + nowSuffix();
    const negProd = await api('/products', 'POST', {
      name: 'E2E Neg',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: negSku, pricePaisa: 50000, stock: 1 }]
    });
    const negVariant = negProd.json?.variants?.[0]?.id ?? '';
    const negNoPin = await api('/products/x/variants/' + negVariant + '/stock/adjust', 'POST', {
      delta: -5,
      reason: 'damaged',
      allow_negative: true
    });
    check(
      'negative stock without PIN rejected 403',
      negNoPin.status === 403 && negNoPin.json?.code === 'PIN_REQUIRED',
      [negNoPin.status, negNoPin.json?.code]
    );
    const negNoFlag = await api(
      '/products/x/variants/' + negVariant + '/stock/adjust',
      'POST',
      { delta: -5, reason: 'damaged' },
      hdr
    );
    check(
      'negative stock without override flag rejected 409',
      negNoFlag.status === 409 && negNoFlag.json?.code === 'STOCK_INSUFFICIENT',
      [negNoFlag.status, negNoFlag.json?.code]
    );
    // F-18: elevation tokens are single-use; reusing hdr after voidOk is rejected 403.
    const negReplay = await api(
      '/products/x/variants/' + negVariant + '/stock/adjust',
      'POST',
      { delta: -5, reason: 'damaged', allow_negative: true },
      hdr
    );
    check(
      'reused elevation token rejected 403 (single-use F-18)',
      negReplay.status === 403 && negReplay.json?.code === 'PIN_REQUIRED',
      [negReplay.status, negReplay.json?.code]
    );
    const elevNeg = await elevationToken();
    const negOk = await api(
      '/products/x/variants/' + negVariant + '/stock/adjust',
      'POST',
      { delta: -5, reason: 'damaged', allow_negative: true },
      { 'X-Elevation-Token': elevNeg }
    );
    check('negative stock with fresh PIN + flag allowed', negOk.status === 201 && negOk.json?.stock === -4, [negOk.status, negOk.json?.stock]);
    const restore = await api('/products/x/variants/' + negVariant + '/stock/adjust', 'POST', {
      delta: 4,
      reason: 'count_adjustment'
    });
    check('stock restored to 0', restore.status === 201 && restore.json?.stock === 0, [restore.status, restore.json?.stock]);
  }
  }});

  sections.push({ name: '17', deps: [], run: async () => {
  console.log('\n=== 17. Staff management + RBAC (FR-AUTH-003/004) ===');
  {
    // Owner invites a staff member via the staff_invite OTP flow.
    const phone = '0300777' + String(1000 + Math.floor(Math.random() * 8999));
    const invite = await api('/staff/invite', 'POST', { phone, role: 'staff', name: 'E2E Staff' });
    check('staff invite 201 with devCode', invite.status === 201 && !!invite.json?.devCode, invite.status);
    const staffUserId = invite.json?.userId ?? '';
    const listStaff = await api('/staff');
    check(
      'staff list contains invitee',
      listStaff.status === 200 && listStaff.json?.some((s: { phone: string; role: string }) => s.phone === phone && s.role === 'staff'),
      listStaff.json
    );

    // Staff login issues a tenant-scoped staff token.
    const verify = await api('/auth/otp/verify', 'POST', { phone, purpose: 'staff_invite', code: invite.json?.devCode });
    check('staff OTP login issues staff token', verify.status === 201 && !!verify.json?.access_token, verify.status);
    const staffToken = verify.json?.access_token ?? '';
    const tok = await fetch(BASE + '/products', { headers: { Authorization: 'Bearer ' + staffToken } });
    check('staff token accesses tenant catalog (200)', tok.status === 200, tok.status);

    // RBAC: staff identity is rejected from owner-only surfaces.
    const staffHeaders = { 'X-Dev-User-Id': 'staff-1', 'X-Dev-Role': 'staff' };
    const whDenied = await api('/webhooks', 'POST', { url: 'https://example.com/hook' }, staffHeaders);
    check(
      'staff blocked from webhooks (403 OWNER_REQUIRED)',
      whDenied.status === 403 && whDenied.json?.code === 'OWNER_REQUIRED',
      [whDenied.status, whDenied.json?.code]
    );
    const subDenied = await api('/subscriptions/subscribe', 'POST', { plan_id: 'x', cycle: 'monthly' }, staffHeaders);
    check(
      'staff blocked from subscriptions (403)',
      subDenied.status === 403 && subDenied.json?.code === 'OWNER_REQUIRED',
      subDenied.status
    );
    const posAllowed = await api('/pos/z-report', 'GET', undefined, staffHeaders);
    check('staff allowed on POS (200)', posAllowed.status === 200, posAllowed.status);

    // Role promotion + removal (owner-only mutations).
    const promoted = await api('/staff/' + staffUserId, 'PATCH', { role: 'owner' });
    check('promote staff to owner', promoted.status === 200 && promoted.json?.role === 'owner', promoted.json?.role);
    const removed = await api('/staff/' + staffUserId, 'DELETE');
    check('remove staff role', removed.status === 200 && removed.json?.removed === true, removed.status);
    const gone = await api('/staff');
    check('staff gone from list', !gone.json?.some((s: { userId: string }) => s.userId === staffUserId), gone.json?.length);

    // Admin billing: subscribe a shop to a plan on its behalf (FR-SUB-002).
    // Pick Pro explicitly — the suite creates hundreds of products and the
    // first-listed plan (Free Trial) caps tenants at 50 (F-024).
    const plans = await api('/plans');
    const planId = (plans.json ?? []).find((p: { name: string }) => p.name === 'Pro')?.id ?? '';
    const adminH = adminHeaders();
    const sub = await api('/admin/shops/' + TENANT + '/subscribe', 'POST', { plan_id: planId, cycle: 'monthly' }, adminH);
    check('admin subscribes shop to plan', sub.status === 201 && !!sub.json?.planName, [sub.status, sub.json?.planName]);
    const me = await api('/subscriptions/me');
    check('subscription visible to tenant', me.status === 200 && !!me.json?.planName, me.status);
  }
  }});

  sections.push({ name: '18', deps: [], run: async () => {
  console.log('\n=== 18. TOTP 2FA (FR-AUTH-007) + product images ===');
  {
    // Unique per run: the per-phone OTP limiter (5/10min) is in-memory but a
    // fixed phone breaks when the suite is re-run against the same server.
    const phone2 = '0300777' + String(10000 + Math.floor(Math.random() * 89999));
    // OTP codes are single-use: request a fresh one before every attempt.
    const freshLogin = async () => {
      const r = await api('/auth/otp/request', 'POST', { phone: phone2, purpose: 'login' });
      return r.json?.devCode ?? '';
    };
    const enroll = await api('/auth/2fa/enroll', 'POST', { phone: phone2 });
    check(
      '2fa enroll returns secret + otpauth URL',
      enroll.status === 201 && !!enroll.json?.secret && String(enroll.json?.otpauth_url).startsWith('otpauth://'),
      enroll.status
    );
    const secret = enroll.json?.secret ?? '';

    const statusOn = await api('/auth/2fa/status?phone=' + phone2);
    check(
      '2fa status reports pending after enroll (F-015)',
      statusOn.status === 200 && statusOn.json?.enabled === false && statusOn.json?.pending === true,
      [statusOn.status, statusOn.json]
    );

    const verifyOk = await api('/auth/2fa/verify', 'POST', { phone: phone2, code: totpCode(secret) });
    check(
      '2fa verify accepts a valid code and confirms enrollment',
      verifyOk.status === 201 && verifyOk.json?.valid === true,
      verifyOk.status
    );

    const statusConfirmed = await api('/auth/2fa/status?phone=' + phone2);
    check(
      '2fa status reports enabled after verify',
      statusConfirmed.status === 200 && statusConfirmed.json?.enabled === true,
      [statusConfirmed.status, statusConfirmed.json]
    );

    const verifyBad = await api('/auth/2fa/verify', 'POST', { phone: phone2, code: '000000' });
    check(
      '2fa verify rejects a wrong code 401',
      verifyBad.status === 401 && verifyBad.json?.code === 'TOTP_INVALID',
      [verifyBad.status, verifyBad.json?.code]
    );

    const loginCode = await freshLogin();
    const noTotp = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: loginCode
    });
    check(
      'login without totp rejected 401',
      noTotp.status === 401 && noTotp.json?.code === 'TOTP_REQUIRED',
      [noTotp.status, noTotp.json?.code]
    );

    const badTotp = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: loginCode,
      totp: '000000'
    });
    check(
      'wrong totp rejected 401',
      badTotp.status === 401 && badTotp.json?.code === 'TOTP_INVALID',
      [badTotp.status, badTotp.json?.code]
    );

    const goodTotp = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: loginCode,
      totp: totpCode(secret)
    });
    check('login with valid totp 201', goodTotp.status === 201 && !!goodTotp.json?.access_token, goodTotp.status);

    const disWrong = await api('/auth/2fa/disable', 'POST', { phone: phone2, code: '000000' });
    check('disable with wrong totp rejected 401', disWrong.status === 401, disWrong.status);

    const disOk = await api('/auth/2fa/disable', 'POST', { phone: phone2, code: totpCode(secret) });
    check('disable 2fa', disOk.status === 201 && disOk.json?.disabled === true, [disOk.status, disOk.json?.disabled]);

    const statusOff = await api('/auth/2fa/status?phone=' + phone2);
    check(
      '2fa status reports disabled after disable',
      statusOff.status === 200 && statusOff.json?.enabled === false,
      [statusOff.status, statusOff.json]
    );

    await pg('DELETE FROM otp_rate_windows WHERE phone = $1', [phone2]);
    const again = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: await freshLogin()
    });
    check('login without totp works after disable', again.status === 201 && !!again.json?.access_token, again.status);

    // FR-MKT-003: products with images surface the image in marketplace search.
    const imgSku = 'E2E-IMG-' + nowSuffix();
    // Success-path image fixtures must satisfy BOTH validators on
    // ProductCreateDto.images (catalog.dto.ts): @IsUrl (requires a TLD, so
    // localhost is rejected) and IMAGE_HOST_ALLOWLIST_RE (S3 host/localhost/
    // PUBLIC_MEDIA_BASE_URL only, so example.com is rejected). The default
    // S3 host is the only host that passes both; violations fail creation
    // with 400 and silently cascade through the rest of the scenario.
    const imgUrl = 'https://storage.clothmarket.pk/e2e/kameez-1.jpg';
    await api('/products', 'POST', {
      name: 'E2E Imaged Kameez',
      taxClass: 'zero',
      status: 'active',
      images: [imgUrl],
      variants: [{ sku: imgSku, pricePaisa: 200000, stock: 3 }]
    });
    const imgSearch = await fetch(BASE + '/marketplace/search?q=' + imgSku);
    const imgJson = await imgSearch.json();
    check(
      'marketplace result carries product image',
      Array.isArray(imgJson) && imgJson.some((r: { sku: string; image: string | null }) => r.sku === imgSku && r.image === imgUrl),
      imgJson?.length
    );
  }
  }});

  sections.push({ name: '19', deps: [], run: async () => {
  console.log('\n=== 19. Returns portal (FR-ORD-008) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const retSku = 'E2E-RET-' + nowSuffix();
    const retProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Returnable',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: retSku, pricePaisa: 150000, stock: 5 }]
      },
      demHeaders
    );
    const retVariant = retProd.json?.variants?.[0]?.id ?? '';

    const stockOf = async (): Promise<number> => {
      const r = await api('/products?search=' + retSku, 'GET', undefined, demHeaders);
      return r.json?.data?.[0]?.variants?.[0]?.stock ?? -1;
    };
    const stockBefore = await stockOf();

    const makeOrder = async (phone: string, qty = 1) => {
      const res = await fetch(BASE + '/s/demo-shop/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: { name: 'R', phone, address: 'Lahore' },
          payment: 'cod',
          items: [{ variantId: retVariant, qty }]
        })
      });
      const json = await res.json();
      return { number: json?.order?.number ?? '', id: json?.order?.id ?? '', totalPaisa: qty * 150000 };
    };

    // Return requests require a delivered order (F-26 / migration 027), so
    // walk COD orders through confirm → process → fulfill → cod-deliver.
    // Each order gets a distinct tracking number so cross-order tracking
    // contamination cannot be masked (reviewer P3).
    const deliver = async (order: { id: string; totalPaisa: number }, trackingNo: string) => {
      await api('/orders/' + order.id + '/status', 'POST', { to: 'confirmed' }, demHeaders);
      await api('/orders/' + order.id + '/status', 'POST', { to: 'processing' }, demHeaders);
      await api('/orders/' + order.id + '/fulfill', 'POST', { courier: 'tcs', tracking_no: trackingNo }, demHeaders);
      return api('/orders/' + order.id + '/cod-delivered', 'POST', { cod_amount_paisa: order.totalPaisa }, demHeaders);
    };

    const orderA = await makeOrder('03008881111', 2);
    await deliver(orderA, 'E2E-TRK-RET-A');
    const track = await fetch(BASE + '/track/' + orderA.number + '?phone=03008881111');
    const trackJson = await track.json();
    const itemId = trackJson?.items?.[0]?.orderItemId ?? '';
    check('track includes items with orderItemId', track.status === 200 && !!itemId, itemId);

    const badPhone = await api('/returns', 'POST', {
      order_number: orderA.number,
      phone: '03000000000',
      order_item_id: itemId,
      qty: 1,
      reason: 'Wrong size'
    });
    check(
      'return with wrong phone rejected 404',
      badPhone.status === 404 && badPhone.json?.code === 'ORDER_NOT_FOUND',
      [badPhone.status, badPhone.json?.code]
    );

    // QTY_EXCEEDS must be tested before any pending request exists — the
    // pending-exists guard fires first otherwise.
    const over = await api('/returns', 'POST', {
      order_number: orderA.number,
      phone: '03008881111',
      order_item_id: itemId,
      qty: 5,
      reason: 'Over'
    });
    check(
      'over-quantity request rejected 400',
      over.status === 400 && over.json?.code === 'QTY_EXCEEDS',
      [over.status, over.json?.code]
    );

    const req1 = await api('/returns', 'POST', {
      order_number: orderA.number,
      phone: '03008881111',
      order_item_id: itemId,
      qty: 1,
      reason: 'Wrong size'
    });
    check('customer submits return request', req1.status === 201 && req1.json?.ok === true, [req1.status, req1.json]);

    const dup = await api('/returns', 'POST', {
      order_number: orderA.number,
      phone: '03008881111',
      order_item_id: itemId,
      qty: 1,
      reason: 'Again'
    });
    check(
      'duplicate pending request rejected 409',
      dup.status === 409 && dup.json?.code === 'PENDING_EXISTS',
      [dup.status, dup.json?.code]
    );

    const track2 = await fetch(BASE + '/track/' + orderA.number + '?phone=03008881111');
    const track2Json = await track2.json();
    check('track shows pending return quantity', track2Json?.items?.[0]?.pendingQty === 1, track2Json?.items?.[0]);

    const list = await api('/returns?status=pending', 'GET', undefined, demHeaders);
    const reqRow = list.json?.data?.find((r: { customer_phone: string }) => r.customer_phone === '03008881111');
    check('shop sees pending return', list.status === 200 && !!reqRow, reqRow?.status);

    const approve = await api('/returns/' + reqRow.id + '/approve', 'POST', { restock: true }, demHeaders);
    check('approve with restock', approve.status === 201 && approve.json?.approved === true, approve.status);

    const notifs = await api('/notifications', 'GET', undefined, demHeaders);
    check(
      'approve sends return_approved notification',
      notifs.status === 200 &&
        Array.isArray(notifs.json) &&
        notifs.json.some((n: { template: string }) => n.template === 'return_approved'),
      notifs.status
    );

    const stockAfter = await stockOf();
    check('restock increments inventory', stockAfter === stockBefore - 1, [stockBefore, stockAfter]);

    const reqAgain = await api('/returns', 'POST', {
      order_number: orderA.number,
      phone: '03008881111',
      order_item_id: itemId,
      qty: 2,
      reason: 'Second attempt'
    });
    check(
      'request beyond returned quantity rejected 400',
      reqAgain.status === 400 && reqAgain.json?.code === 'QTY_EXCEEDS',
      [reqAgain.status, reqAgain.json?.code]
    );

    // Reject path on a second order.
    const orderB = await makeOrder('03008881112', 1);
    await deliver(orderB, 'E2E-TRK-RET-B');
    const trackB = await fetch(BASE + '/track/' + orderB.number + '?phone=03008881112');
    const itemB = (await trackB.json())?.items?.[0]?.orderItemId ?? '';
    await api('/returns', 'POST', {
      order_number: orderB.number,
      phone: '03008881112',
      order_item_id: itemB,
      qty: 1,
      reason: 'Changed my mind'
    });
    const list2 = await api('/returns?status=pending', 'GET', undefined, demHeaders);
    const req2Row = list2.json?.data?.find((r: { customer_phone: string }) => r.customer_phone === '03008881112');
    const reject = await api('/returns/' + req2Row.id + '/reject', 'POST', {}, demHeaders);
    check('shop rejects return request', reject.status === 201 && reject.json?.rejected === true, reject.status);

    const list3 = await api('/returns?status=rejected', 'GET', undefined, demHeaders);
    const rejectedRow = list3.json?.data?.find((r: { customer_phone: string }) => r.customer_phone === '03008881112');
    check('rejected request visible in filter', !!rejectedRow, rejectedRow?.status);

    const notifs2 = await api('/notifications', 'GET', undefined, demHeaders);
    check(
      'reject sends return_rejected notification',
      Array.isArray(notifs2.json) &&
        notifs2.json.some((n: { template: string }) => n.template === 'return_rejected'),
      notifs2.status
    );

    // NFR-010: cross-tenant isolation — DEMO returns invisible to the e2e tenant.
    const isoList = await api('/returns', 'GET', undefined, { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER });
    check(
      'demo returns not visible to other tenant',
      isoList.status === 200 &&
        !isoList.json?.data?.some((r: { customer_phone: string }) => r.customer_phone === '03008881111'),
      isoList.status
    );
  }
  }});

  sections.push({ name: '20', deps: [], run: async () => {
  console.log('\n=== 20. Customer accounts (FR-STF-006) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    // Random phone per run: the OTP limiter is per-phone (5 per 10 min).
    const acctPhone = '0301' + String(10000000 + Math.floor(Math.random() * 89999999));

    // Order + return first, so the account view has data to show.
    const acctSku = 'E2E-ACC-' + nowSuffix();
    const acctProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Account Item',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: acctSku, pricePaisa: 90000, stock: 3 }]
      },
      demHeaders
    );
    const acctVariant = acctProd.json?.variants?.[0]?.id ?? '';
    const checkoutC = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Ayesha', phone: acctPhone, address: 'Karachi' },
        payment: 'cod',
        items: [{ variantId: acctVariant, qty: 1 }]
      })
    });
    const orderC = await checkoutC.json();
    const orderCId = orderC?.order?.id ?? '';
    await api('/orders/' + orderCId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    await api('/orders/' + orderCId + '/status', 'POST', { to: 'processing' }, demHeaders);
    await api('/orders/' + orderCId + '/fulfill', 'POST', { courier: 'tcs', tracking_no: 'E2E-TRK-ACC' }, demHeaders);
    await api('/orders/' + orderCId + '/cod-delivered', 'POST', { cod_amount_paisa: 90000 }, demHeaders);
    const trackC = await fetch(BASE + '/track/' + orderC.order.number + '?phone=' + acctPhone);
    const itemC = (await trackC.json())?.items?.[0]?.orderItemId ?? '';
    const retC = await api('/returns', 'POST', {
      order_number: orderC.order.number,
      phone: acctPhone,
      order_item_id: itemC,
      qty: 1,
      reason: 'Color mismatch'
    });
    check('account order return requested', retC.status === 201 && retC.json?.ok === true, [retC.status, retC.json]);

    const otpReq = await api('/storefront/otp/request', 'POST', { slug: 'demo-shop', phone: acctPhone });
    check(
      'customer otp request returns dev_code',
      otpReq.status === 201 && !!otpReq.json?.dev_code,
      [otpReq.status, otpReq.json]
    );

    const badVerify = await api('/storefront/otp/verify', 'POST', { slug: 'demo-shop', phone: acctPhone, code: '000000' });
    check('wrong customer otp rejected 401', badVerify.status === 401, badVerify.status);

    const verify = await api('/storefront/otp/verify', 'POST', {
      slug: 'demo-shop',
      phone: acctPhone,
      code: otpReq.json.dev_code
    });
    check('customer otp verify issues token', verify.status === 201 && !!verify.json?.access_token, verify.status);

    const meNoAuth = await api('/storefront/me', 'GET');
    check('me without token rejected 401', meNoAuth.status === 401, meNoAuth.status);

    const authH = { Authorization: 'Bearer ' + verify.json.access_token };
    const me = await api('/storefront/me', 'GET', undefined, authH);
    check(
      'me lists my order',
      me.status === 200 && me.json?.orders?.some((o: { number: string }) => o.number === orderC.order.number),
      [me.status, me.json?.orders]
    );
    check(
      'me orders use camelCase',
      typeof me.json?.orders?.[0]?.totalPaisa === 'number' && me.json?.orders?.[0]?.total_paisa === undefined,
      me.json?.orders
    );
    const myRet = me.json?.returns?.find((r: { status: string }) => r.status === 'pending');
    check('me lists my pending return', me.status === 200 && !!myRet, myRet);

    const apprC = await api('/returns/' + myRet.id + '/approve', 'POST', { restock: true, resolution: 'refund' }, demHeaders);
    check('account return approved with resolution', apprC.status === 201 && apprC.json?.approved === true, apprC.status);

    const me2 = await api('/storefront/me', 'GET', undefined, authH);
    check(
      'me shows approved return resolution',
      me2.json?.returns?.some(
        (r: { id: string; status: string; resolution: string }) =>
          r.id === myRet.id && r.status === 'approved' && r.resolution === 'refund'
      ),
      me2.json?.returns
    );
  }
  }});

  sections.push({ name: '21', deps: [], run: async () => {
  console.log('\n=== 21. Low-stock alerts + KPIs (FR-CAT-005 / FR-RPT-001) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const lowSku = 'E2E-LOW-' + nowSuffix();
    const lowProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Low Stock',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: lowSku, pricePaisa: 100000, stock: 3, lowStockThreshold: 2 }]
      },
      demHeaders
    );
    const lowVariant = lowProd.json?.variants?.[0]?.id ?? '';

    // A storefront sale (not the manual adjust endpoint) must trigger the alert.
    const lowCheckout = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'L', phone: '0300' + String(20000000 + Math.floor(Math.random() * 79999999)), address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: lowVariant, qty: 1 }]
      })
    });
    check('low-stock checkout succeeds', lowCheckout.status === 201, lowCheckout.status);

    const countLowHits = (list: unknown): number =>
      Array.isArray(list)
        ? list.filter((n: { template: string; payload: { sku?: string } }) => n.template === 'low_stock' && n.payload?.sku === lowSku).length
        : 0;

    const notifs = await api('/notifications', 'GET', undefined, demHeaders);
    const lowHits = countLowHits(notifs.json);
    check('checkout triggers low_stock notification', lowHits >= 1, lowHits);

    const kpis = await api('/dashboard/kpis', 'GET', undefined, demHeaders);
    check(
      'kpis report lowStockCount',
      kpis.status === 200 && kpis.json?.lowStockCount >= 1,
      [kpis.status, kpis.json?.lowStockCount]
    );
    check(
      'kpis list the low-stock item',
      kpis.json?.lowStockItems?.some((i: { sku: string }) => i.sku === lowSku),
      kpis.json?.lowStockItems
    );

    // Restocking above the threshold must NOT emit another alert.
    const restock = await api(
      '/products/' + lowProd.json.id + '/variants/' + lowVariant + '/stock/adjust',
      'POST',
      { delta: 10, reason: 'received' },
      demHeaders
    );
    check('restock succeeds', restock.status === 201, restock.status);

    const notifs2 = await api('/notifications', 'GET', undefined, demHeaders);
    const lowHits2 = countLowHits(notifs2.json);
    check('restock above threshold does not alert', lowHits2 === lowHits, [lowHits, lowHits2]);
  }
  }});

  sections.push({ name: '22', deps: [], run: async () => {
  console.log('\n=== 22. Address book + checkout notification (FR-STF-006 / FR-NTF-002) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const acct2Phone = '0302' + String(10000000 + Math.floor(Math.random() * 89999999));

    const addrSku = 'E2E-ADDR-' + nowSuffix();
    const addrProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Address Item',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: addrSku, pricePaisa: 80000, stock: 2 }]
      },
      demHeaders
    );
    const addrVariant = addrProd.json?.variants?.[0]?.id ?? '';

    // Checkout itself must send the order_placed confirmation.
    const order2 = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Books Buyer', phone: acct2Phone, address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: addrVariant, qty: 1 }]
      })
    });
    const order2Json = await order2.json();
    check('address-book checkout succeeds', order2.status === 201, order2.status);

    const placedNotifs = await api('/notifications', 'GET', undefined, demHeaders);
    check(
      'checkout sends order_placed notification',
      Array.isArray(placedNotifs.json) &&
        placedNotifs.json.some(
          (n: { template: string; payload: { order?: string } }) =>
            n.template === 'order_placed' && n.payload?.order === order2Json.order.number
        ),
      placedNotifs.status
    );

    const otpReq2 = await api('/storefront/otp/request', 'POST', { slug: 'demo-shop', phone: acct2Phone });
    const verify2 = await api('/storefront/otp/verify', 'POST', {
      slug: 'demo-shop',
      phone: acct2Phone,
      code: otpReq2.json?.dev_code
    });
    check('address-book otp verify', verify2.status === 201 && !!verify2.json?.access_token, verify2.status);

    const authH2 = { Authorization: 'Bearer ' + verify2.json.access_token };
    const meBefore = await api('/storefront/me', 'GET', undefined, authH2);
    check(
      'me includes checkout address',
      Array.isArray(meBefore.json?.profile?.addresses) && meBefore.json.profile.addresses.includes('Lahore'),
      meBefore.json?.profile?.addresses
    );

    const noAuthPatch = await api('/storefront/me/addresses', 'PATCH', { addresses: ['X'] });
    check('patch without token rejected 401', noAuthPatch.status === 401, noAuthPatch.status);

    const newAddresses = ['Home, Lahore', 'Office, Karachi'];
    const patch = await api('/storefront/me/addresses', 'PATCH', { addresses: newAddresses }, authH2);
    check(
      'address book saves and returns updated me',
      patch.status === 200 &&
        JSON.stringify(patch.json?.profile?.addresses) === JSON.stringify(newAddresses),
      [patch.status, patch.json?.profile?.addresses]
    );

    const meAfter = await api('/storefront/me', 'GET', undefined, authH2);
    check(
      'me returns saved addresses',
      JSON.stringify(meAfter.json?.profile?.addresses) === JSON.stringify(newAddresses),
      meAfter.json?.profile?.addresses
    );
  }
  }});

  sections.push({ name: '23', deps: [], run: async () => {
  console.log('\n=== 23. Security hardening (SEC-01/02) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };

    // Customer tokens must be confined to /storefront/* (C-1).
    const secPhone = '0303' + String(10000000 + Math.floor(Math.random() * 89999999));
    const otpReq = await api('/storefront/otp/request', 'POST', { slug: 'demo-shop', phone: secPhone });
    const verify = await api('/storefront/otp/verify', 'POST', {
      slug: 'demo-shop',
      phone: secPhone,
      code: otpReq.json?.dev_code
    });
    const custH = { Authorization: 'Bearer ' + verify.json.access_token };
    const custProducts = await api('/products', 'GET', undefined, custH);
    check('customer token rejected on tenant API', custProducts.status === 403, custProducts.status);
    const custMe = await api('/storefront/me', 'GET', undefined, custH);
    check('customer token still works on /storefront/me', custMe.status === 200, custMe.status);

    // API keys are confined to /pub/v1 (fail-closed without dev headers).
    const key = await api('/api-keys', 'POST', { name: 'e2e-sec-key' }, demHeaders);
    const keyProducts = await fetch(BASE + '/products', { headers: { 'X-Api-Key': key.json.api_key } });
    check('api key rejected on internal API', keyProducts.status === 403, keyProducts.status);
    const pubOk = await fetch(BASE + '/pub/v1/products', { headers: { 'X-Api-Key': key.json.api_key } });
    check('api key still works on /pub/v1', pubOk.status === 200, pubOk.status);

    // Delivery must go through cod-delivered (C-3).
    const secProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Sec Item',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: 'E2E-SEC-' + nowSuffix(), pricePaisa: 50000, stock: 2 }]
      },
      demHeaders
    );
    const secVariant = secProd.json?.variants?.[0]?.id ?? '';
    const secCheckout = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Sec', phone: '0300' + String(50000000 + Math.floor(Math.random() * 49999999)), address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: secVariant, qty: 1 }]
      })
    });
    const secOrder = await secCheckout.json();
    const deliveredViaStatus = await api('/orders/' + secOrder.order.id + '/status', 'POST', { to: 'delivered' }, demHeaders);
    check('generic delivered transition rejected 409', deliveredViaStatus.status === 409, deliveredViaStatus.status);

    // cs-11: non-cash methods were removed from the POS contract (no client or
    // live gateway implements them) — 'card' now fails DTO validation (400).
    const cart = await api('/pos/carts', 'POST', { device_id: 'e2e-sec-device' + TENANT_NS }, demHeaders);
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: secVariant, qty: 1 }, demHeaders);
    const cardCheckout = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'card', amountPaisa: 50000 }] },
      demHeaders
    );
    check(
      'card POS payment rejected by validation (non-cash removed from contract)',
      cardCheckout.status === 400 && cardCheckout.json?.code === 'VALIDATION_ERROR',
      [cardCheckout.status, cardCheckout.json?.code]
    );
  }
  }});

  sections.push({ name: '24', deps: [], run: async () => {
  console.log('\n=== 24. Outbox worker (Postgres, migration 019) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'owner-1' };

    // A POS sale enqueues a sale_completed notification as 'queued'; the
    // worker claims it and flips it to 'sent' shortly after.
    const obProd = await api(
      '/products',
      'POST',
      {
        name: 'E2E Outbox Item',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: 'E2E-OBX-' + nowSuffix(), pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const obVariant = obProd.json?.variants?.[0]?.id ?? '';
    const obCart = await api('/pos/carts', 'POST', { device_id: 'e2e-outbox-device' + TENANT_NS }, demHeaders);
    await api('/pos/carts/' + obCart.json.id + '/items', 'POST', { variantId: obVariant, qty: 1 }, demHeaders);
    const obCheckout = await api(
      '/pos/carts/' + obCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 100000 }] },
      demHeaders
    );
    check('outbox sale checkout 201', obCheckout.status === 201, obCheckout.status);

    let notifStatus: string | undefined;
    for (let i = 0; i < 10; i++) {
      const list = await api('/notifications', 'GET', undefined, demHeaders);
      const row = (list.json as { template: string; status: string }[]).find(
        (n) => n.template === 'sale_completed'
      );
      if (row && row.status === 'sent') {
        notifStatus = row.status;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    check('outbox worker transitions notification to sent', notifStatus === 'sent', notifStatus);
  }
  }});

  sections.push({ name: '25', deps: [], run: async () => {
  console.log('\n=== 25. Full-Platform Remediation Verification (F-02..F-85) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'owner-1' };

    // F-17: Static 4-6 digit Manager PIN set + status + elevation verification
    const pinPhone = '03007779999';
    const setPin = await api('/auth/pin/set', 'POST', { phone: pinPhone, pin: '5842' }, demHeaders);
    check('manager 4-digit PIN set (201)', setPin.status === 201 && setPin.json?.ok === true, setPin.status);
    const pinStat = await api('/auth/pin/status?phone=' + pinPhone, 'GET', undefined, demHeaders);
    check('manager PIN status reports configured', pinStat.status === 200 && pinStat.json?.configured === true, pinStat.json);
    const pinElev = await api('/auth/pin/verify', 'POST', { phone: pinPhone, pin: '5842', purpose: 'pos_sensitive' }, demHeaders);
    check('4-digit manager PIN issues elevation token', pinElev.status === 201 && !!pinElev.json?.elevation_token, pinElev.status);

    // F-11: Category CRUD + Product PATCH/DELETE + Barcode lookup (F-49)
    // AUD-C4-001: categories have NO slug field (removed from the DTOs in
    // da64da6; uniqueness is lower(name) per tenant) — the stale slug payload
    // 400s under the CI-only FORBID_NON_WHITELISTED gate.
    const catCreate = await api('/categories', 'POST', { name: 'E2E Category ' + nowSuffix() }, demHeaders);
    check('category created (201)', catCreate.status === 201 && !!catCreate.json?.id, catCreate.status);
    const catId = catCreate.json?.id ?? '';
    // Per-run name: categories.name is unique per tenant and section 25 runs
    // in TWO shards (assigned + as a dependency of 26) against the shared
    // DEMO tenant — a fixed name 409s when both rename concurrently.
    const catUpdatedName = 'E2E Category Updated ' + nowSuffix();
    const catPatch = await api('/categories/' + catId, 'PATCH', { name: catUpdatedName }, demHeaders);
    check('category updated (200)', catPatch.status === 200 && catPatch.json?.name === catUpdatedName, catPatch.status);

    const bcode = '896499' + String(Date.now()).slice(-7);
    const prodCreate = await api(
      '/products',
      'POST',
      {
        name: 'E2E Std Tax Product',
        categoryId: catId,
        taxClass: 'std',
        status: 'active',
        variants: [{ sku: 'E2E-STD-' + nowSuffix(), barcode: bcode, pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const prodId = prodCreate.json?.id ?? '';
    const stdVarId = prodCreate.json?.variants?.[0]?.id ?? '';
    const bcLookup = await api('/barcodes/' + bcode, 'GET', undefined, demHeaders);
    check('barcode lookup resolves variant (200)', bcLookup.status === 200 && bcLookup.json?.variant?.id === stdVarId, bcLookup.status);

    // F-03: Storefront checkout applies 17% GST on 'std' taxClass products
    // Retry loop: section 37 (a parallel shard against the shared DEMO
    // tenant) briefly PATCHes demo-shop's tax_classes to [] and restores —
    // a checkout landing in that window would compute 0% tax.
    let stdCoJson: any = {};
    for (let taxAttempt = 0; taxAttempt < 3; taxAttempt += 1) {
      const stdCo = await fetch(BASE + '/s/demo-shop/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: { name: 'Tax Buyer', phone: '03001119999', address: 'Lahore' },
          payment: 'cod',
          items: [{ variantId: stdVarId, qty: 1 }]
        })
      });
      stdCoJson = await stdCo.json();
      if (stdCo.status === 201 && stdCoJson?.order?.taxPaisa === 17000) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    check(
      'storefront checkout applies 17% tax on std product (100000 + 17000 = 117000)',
      stdCoJson?.order?.taxPaisa === 17000 && stdCoJson?.order?.totalPaisa === 117000,
      [stdCoJson?.order?.taxPaisa, stdCoJson?.order?.totalPaisa]
    );

    const prodPatch = await api('/products/' + prodId, 'PATCH', { name: 'E2E Std Updated' }, demHeaders);
    check('product PATCH updates name (200)', prodPatch.status === 200 && prodPatch.json?.name === 'E2E Std Updated', prodPatch.status);
    // dash-12: variant PATCH — the dashboard variant-edit dialog targets this
    // endpoint (sku/size/color/price/compareAt/barcode/lowStockThreshold).
    const updBarcode = 'E2E-UPD-' + String(Date.now()).slice(-9);
    const varPatch = await api(
      '/products/' + prodId + '/variants/' + stdVarId,
      'PATCH',
      { sku: 'E2E-STD-UPD-' + nowSuffix(), size: 'M', color: 'Blue', pricePaisa: 120000, barcode: updBarcode },
      demHeaders
    );
    check(
      'variant PATCH updates sku/size/color/price/barcode (200)',
      varPatch.status === 200 &&
        varPatch.json?.sku !== prodCreate.json?.variants?.[0]?.sku &&
        varPatch.json?.size === 'M' &&
        varPatch.json?.color === 'Blue' &&
        varPatch.json?.pricePaisa === 120000 &&
        varPatch.json?.barcode === updBarcode,
      varPatch.status
    );
    const prodDel = await api('/products/' + prodId, 'DELETE', undefined, demHeaders);
    check('product DELETE archives product (200)', prodDel.status === 200 && prodDel.json?.archived === true, prodDel.status);
    const catDel = await api('/categories/' + catId, 'DELETE', undefined, demHeaders);
    check('category DELETE succeeds (200)', catDel.status === 200 && catDel.json?.deleted === true, catDel.status);

    // PERF-010: the trigger (migration 062) keeps tenant.product_count in
    // sync with the active product count after creates/archives. The DEMO
    // tenant is shared by every shard, so a concurrent shard's product
    // create/archive can commit between the two reads — poll until the pair
    // is consistent (bounded) instead of flaking on a mid-transaction read.
    for (const tid of [TENANT, DEMO]) {
      let storedCount = -1;
      let realCount = -1;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const stored = await pgRows<{ product_count: number }>('SELECT product_count FROM tenants WHERE id = $1', [tid]);
        const real = await pgRows<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE tenant_id = $1 AND status = 'active'", [tid]);
        storedCount = Number(stored[0]?.product_count);
        realCount = Number(real[0]?.n);
        if (storedCount === realCount) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      check('PERF-010: trigger keeps tenant.product_count in sync',
        storedCount === realCount, [tid, storedCount, realCount]);
    }

    // F-57: Shipping zone PATCH & DELETE
    const zoneCreate = await api('/shipping/zones', 'POST', {
      city: 'Multan-' + nowSuffix(),
      areas: ['Cantt'],
      charge_paisa: 25000,
      delivery_days: 3
    }, demHeaders);
    const zoneId = zoneCreate.json?.id ?? '';
    const zonePatch = await api('/shipping/zones/' + zoneId, 'PATCH', { charge_paisa: 30000 }, demHeaders);
    check('shipping zone PATCH updates charge (200)', zonePatch.status === 200 && zonePatch.json?.chargePaisa === 30000, zonePatch.status);
    const zoneDel = await api('/shipping/zones/' + zoneId, 'DELETE', undefined, demHeaders);
    check('shipping zone DELETE succeeds (200)', zoneDel.status === 200 && zoneDel.json?.deleted === true, zoneDel.status);

    // F-16 & F-56: Shop registration + Shop settings GET/PATCH
    // APIDB-019: owner phone must be proven by a shop_register OTP first.
    const newSlug = 'e2e-reg-' + nowSuffix();
    const regPhone = '0300555' + String(1000 + Math.floor(Math.random() * 8999));
    const regOtpReq = await fetch(BASE + '/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: regPhone, purpose: 'shop_register' })
    });
    const regOtpJson = await regOtpReq.json();
    // Negative gate: an explicit WRONG 6-digit code reaches the service gate
    // (a missing code field is rejected by ValidationPipe with 400 instead).
    const noOtp = await fetch(BASE + '/shops/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'e2e-no-otp-' + nowSuffix(),
        name: 'No OTP',
        owner_phone: regPhone,
        code: '000000'
      })
    });
    const noOtpJson = await noOtp.json();
    check(
      'shop registration without owner OTP rejected 401 (APIDB-019)',
      noOtp.status === 401 && noOtpJson?.code === 'OTP_INVALID',
      [noOtp.status, noOtpJson?.code]
    );
    const regShop = await fetch(BASE + '/shops/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: newSlug,
        name: 'E2E Registered Boutique',
        city: 'Islamabad',
        owner_phone: regPhone,
        code: String(regOtpJson?.devCode ?? '')
      })
    });
    regJson = await regShop.json();
    check(
      'public shop registration creates pending tenant (201) and omits owner_user_id (APIDB-019)',
      regShop.status === 201 && regJson?.slug === newSlug && !('owner_user_id' in regJson),
      [regShop.status, regJson]
    );

    const getSettings = await api('/shop/settings', 'GET', undefined, demHeaders);
    check('GET /shop/settings returns tenant settings (200)', getSettings.status === 200 && getSettings.json?.slug === 'demo-shop', getSettings.status);
    const patchSettings = await api('/shop/settings', 'PATCH', { city: 'Lahore' }, demHeaders);
    check('PATCH /shop/settings updates settings (200)', patchSettings.status === 200, patchSettings.status);

    // F-28: Self-merge rejected 400
    const selfMerge = await api('/customers/merge', 'POST', { keep_id: DEMO, merge_id: DEMO }, demHeaders);
    check('customer self-merge rejected 400', selfMerge.status === 400 && selfMerge.json?.code === 'SELF_MERGE', [selfMerge.status, selfMerge.json?.code]);

    // F-07: SSRF IPv4-mapped IPv6 webhook rejected 400
    const ssrfWh = await api('/webhooks', 'POST', { url: 'http://[::ffff:169.254.169.254]/latest/meta-data' }, demHeaders);
    check('SSRF IPv4-mapped IPv6 webhook rejected 400', ssrfWh.status === 400, ssrfWh.status);

    // F-85: Admin support session is read-only on owner-guarded mutations
    // (adm-06: mint the one-time code, then exchange it for the scoped JWT).
    const supSession = await api(
      '/admin/shops/' + TENANT + '/support-session',
      'POST',
      { reason: 'e2e read-only check' },
      adminHeaders()
    );
    const supExchange = await api('/admin/support-session/exchange', 'POST', { code: supSession.json?.code ?? '' });
    supTok = supExchange.json?.scoped_token ?? '';
    const supMutate = await fetch(BASE + '/shop/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + supTok },
      body: JSON.stringify({ city: 'Hacked' })
    });
    check('support session blocked from owner mutations (403)', supMutate.status === 403, supMutate.status);

    // === 26. Second-Pass Audit Remediation Verification (C-01..M-21) ===
  }
  }});

  sections.push({ name: '26', deps: ["25"], run: async () => {
    console.log('\n=== 26. Second-Pass Audit Remediation Verification (C-01..M-21) ===');
  {
    // Values produced by section 25 (a dependency of this section) but
    // declared there as block-local consts — re-declared here.
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'owner-1' };
    const pinPhone = '03007779999';
    // C-01: registerShop returns both id and tenant_id
    check(
      'register_shop returns both id and tenant_id (C-01)',
      typeof regJson?.id === 'string' && regJson.id === regJson?.tenant_id,
      regJson
    );

    // C-02: staff role blocked from setting Manager PIN
    const staffSetPin = await api(
      '/auth/pin/set',
      'POST',
      { pin: '9999', phone: '03007770001' },
      { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'staff-1', 'X-Dev-Role': 'staff' }
    );
    check('staff blocked from setting Manager PIN (403 C-02)', staffSetPin.status === 403, [staffSetPin.status, staffSetPin.json]);

    // H-03: support session blocked from non-owner POS mutations globally (403 SUPPORT_SESSION_READ_ONLY)
    const supPosMutate = await fetch(BASE + '/pos/carts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + supTok },
      body: JSON.stringify({ device_id: 'sup-hack' + TENANT_NS })
    });
    const supPosJson = await supPosMutate.json();
    check(
      'support session blocked on POS POST (403 SUPPORT_SESSION_READ_ONLY H-03)',
      supPosMutate.status === 403 && supPosJson?.code === 'SUPPORT_SESSION_READ_ONLY',
      [supPosMutate.status, supPosJson?.code]
    );

    // H-04: staff blocked from catalog mutations (403 OWNER_REQUIRED)
    const staffCreateProd = await api(
      '/products',
      'POST',
      { name: 'Staff Unauthorized', variants: [{ sku: 'STF-1', pricePaisa: 10000, stock: 1 }] },
      { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'staff-1', 'X-Dev-Role': 'staff' }
    );
    check(
      'staff blocked from POST /products (403 OWNER_REQUIRED H-04)',
      staffCreateProd.status === 403 && staffCreateProd.json?.code === 'OWNER_REQUIRED',
      [staffCreateProd.status, staffCreateProd.json?.code]
    );

    // H-10: deactivated shipping zone stays visible in /shipping/zones but hidden from /s/:slug/zones
    const zInact = await api('/shipping/zones', 'POST', {
      city: 'Quetta-' + nowSuffix(),
      areas: ['Jinnah Road'],
      charge_paisa: 35000,
      delivery_days: 4
    }, demHeaders);
    const zInactId = zInact.json?.id ?? '';
    await api('/shipping/zones/' + zInactId, 'PATCH', { active: false }, demHeaders);
    const dashZones = await api('/shipping/zones', 'GET', undefined, demHeaders);
    const sfZonesRes = await fetch(BASE + '/s/demo-shop/zones');
    const sfZones = (await sfZonesRes.json()) as { id: string }[];
    check(
      'inactive zone visible in dashboard /shipping/zones but hidden from storefront /s/:slug/zones (H-10)',
      Array.isArray(dashZones.json) &&
        dashZones.json.some((z: { id: string }) => z.id === zInactId) &&
        Array.isArray(sfZones) &&
        !sfZones.some((z) => z.id === zInactId),
      [dashZones.status, sfZonesRes.status]
    );
    await api('/shipping/zones/' + zInactId, 'DELETE', undefined, demHeaders);

    // M-15: invalid date range in reports returns 400 INVALID_DATE_RANGE instead of 500
    const badReport = await api('/reports/sales?from=not-a-date&to=2026-12-31', 'GET', undefined, demHeaders);
    check(
      'invalid report date range rejected 400 INVALID_DATE_RANGE (M-15)',
      badReport.status === 400 && badReport.json?.code === 'INVALID_DATE_RANGE',
      [badReport.status, badReport.json?.code]
    );

    // H-06: POS return on a taxed ('std', 17% GST) sale refunds the full taxed amount (117000 paisa)
    const taxProd = await api(
      '/products',
      'POST',
      {
        name: 'Taxed Return Test',
        taxClass: 'std',
        status: 'active',
        variants: [{ sku: 'TAX-RET-' + nowSuffix(), pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const taxVarId = taxProd.json?.variants?.[0]?.id ?? '';
    const taxVarSku = taxProd.json?.variants?.[0]?.sku ?? '';
    const taxCart = await api('/pos/carts', 'POST', { device_id: 'e2e-tax-ret' + TENANT_NS }, demHeaders);
    await api('/pos/carts/' + taxCart.json.id + '/items', 'POST', { variantId: taxVarId, qty: 1 }, demHeaders);
    const taxCo = await api(
      '/pos/carts/' + taxCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 117000 }] },
      { ...demHeaders, 'Idempotency-Key': 'idem-tax-ret-' + nowSuffix() }
    );
    const taxElev = await api(
      '/auth/pin/verify',
      'POST',
      { phone: pinPhone, pin: '5842', purpose: 'pos_sensitive', tenant_id: DEMO },
      demHeaders
    );
    const taxRet = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId: taxCo.json?.invoice?.id ?? taxCo.json?.invoice?.number,
        items: [{ variantId: taxVarId, qty: 1, reason: 'Tax refund test' }],
        refundMethod: 'cash'
      },
      { ...demHeaders, 'X-Elevation-Token': taxElev.json?.elevation_token ?? '' }
    );
    check(
      'POS return on taxed std item refunds full 117000 paisa (100000 + 17000 GST, H-06)',
      taxRet.status === 201 && taxRet.json?.credit_note?.amountPaisa === 117000,
      [taxRet.status, taxRet.json?.credit_note?.amountPaisa]
    );

    // H-07: archiving product blocks barcode lookup (404) and POS cart add (409 PRODUCT_UNAVAILABLE)
    await api('/products/' + taxProd.json.id, 'DELETE', undefined, demHeaders);
    const archLookup = await api('/barcodes/' + encodeURIComponent(taxVarSku), 'GET', undefined, demHeaders);
    check('archived product hidden from barcode lookup (404 H-07)', archLookup.status === 404, archLookup.status);
    const archCart = await api('/pos/carts', 'POST', { device_id: 'e2e-arch-cart' + TENANT_NS }, demHeaders);
    const archCartAdd = await api('/pos/carts/' + archCart.json.id + '/items', 'POST', { variantId: taxVarId, qty: 1 }, demHeaders);
    check(
      'archived product blocked from POS cart add (409 PRODUCT_UNAVAILABLE H-07)',
      archCartAdd.status === 409 && archCartAdd.json?.code === 'PRODUCT_UNAVAILABLE',
      [archCartAdd.status, archCartAdd.json?.code]
    );

    // cs-13 (3.12): draft products blocked from POS cart add (parity with storefront F-22)
    const draftProd = await api('/products', 'POST', {
      name: 'Draft Block Test',
      taxClass: 'std',
      status: 'draft',
      variants: [{ sku: 'DRAFT-' + nowSuffix(), pricePaisa: 50000, stock: 5 }]
    }, demHeaders);
    const draftVarId = draftProd.json?.variants?.[0]?.id ?? '';
    const draftCart = await api('/pos/carts', 'POST', { device_id: 'e2e-draft-cart' + TENANT_NS }, demHeaders);
    const draftAdd = await api('/pos/carts/' + draftCart.json.id + '/items', 'POST', { variantId: draftVarId, qty: 1 }, demHeaders);
    check(
      'draft product blocked from POS cart add (409 PRODUCT_UNAVAILABLE cs-13)',
      draftAdd.status === 409 && draftAdd.json?.code === 'PRODUCT_UNAVAILABLE',
      [draftAdd.status, draftAdd.json?.code]
    );

    // M-04: duplicate category name returns 409 DUPLICATE_RESOURCE (not 500)
    // AUD-C4-001: uniqueness is lower(name) per tenant — no slug field.
    const dupName = 'dup-cat-' + nowSuffix();
    await api('/categories', 'POST', { name: dupName }, demHeaders);
    const dupCat2 = await api('/categories', 'POST', { name: dupName }, demHeaders);
    check(
      'duplicate category name returns 409 DUPLICATE_RESOURCE (M-04)',
      dupCat2.status === 409 && dupCat2.json?.code === 'DUPLICATE_RESOURCE',
      [dupCat2.status, dupCat2.json?.code]
    );
  }
  }});

  sections.push({ name: '27', deps: [], run: async () => {
  console.log('\n27. Pass-3 Audit Remediation Verification');
  {
    // P3-C01: Customer phone cannot self-elevate via pos_sensitive OTP when caller role is staff
    // Per-run random phone: the API's in-memory PIN lockout (per phone,
    // PIN_MAX_ATTEMPTS failures) would otherwise accumulate across runs and
    // across parallel shards that both execute this section (27 is a
    // dependency of 28, so two shards run it) — a fixed phone 429s.
    const custElevPhone = '0300555' + String(1000 + Math.floor(Math.random() * 8999));
    await api('/customers', 'POST', { name: 'Customer Self-Elev Test', phone: custElevPhone });
    const custOtp = await api('/auth/otp/request', 'POST', { phone: custElevPhone, purpose: 'pos_sensitive' });
    const custPinRes = await api(
      '/auth/pin/verify',
      'POST',
      { phone: custElevPhone, pin: custOtp.json?.devCode ?? '1234', purpose: 'pos_sensitive', tenant_id: TENANT },
      { 'X-Dev-Role': 'staff' }
    );
    check(
      'P3-C01: customer phone rejected from pos_sensitive PIN elevation when caller is staff (401 PIN_INVALID)',
      custPinRes.status === 401 && custPinRes.json?.code === 'PIN_INVALID',
      [custPinRes.status, custPinRes.json]
    );

    // P3-H04: Elevation token issued for OTHER tenant rejected on TENANT operation
    const otherElevReq = await api(
      '/auth/pin/verify',
      'POST',
      { phone: '03007778888', pin: '1234', purpose: 'pos_sensitive', tenant_id: OTHER },
      { 'X-Dev-Tenant-Id': OTHER, 'X-Dev-Role': 'owner' }
    );
    const p3Cart = await api('/pos/carts', 'POST', { device_id: 'p3-dev' + TENANT_NS });
    const p3DiscCrossTenant = await api(
      '/pos/carts/' + p3Cart.json.id + '/discount',
      'POST',
      { type: 'percent', value: 50 },
      { 'X-Elevation-Token': otherElevReq.json?.elevation_token ?? '' }
    );
    check(
      'P3-H04: elevation token issued for OTHER tenant rejected on TENANT discount override (403 PIN_REQUIRED)',
      p3DiscCrossTenant.status === 403 && p3DiscCrossTenant.json?.code === 'PIN_REQUIRED',
      [p3DiscCrossTenant.status, p3DiscCrossTenant.json]
    );

    // P3-H01 & P3-M02: Invoice lookup/void by human-readable number & POS return updates paidPaisa + status='returned'
    const p3Sku = 'P3-SKU-' + nowSuffix();
    const p3Prod = await api('/products', 'POST', {
      name: 'Pass-3 Kurta',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: p3Sku, pricePaisa: 150000, stock: 10 }]
    });
    p3VarId = p3Prod.json.variants[0].id as string;
    p3ProdId = p3Prod.json?.id ?? '';

    // Create first POS sale and return all items via human-readable invoice number
    const p3Cart1 = await api('/pos/carts', 'POST', { device_id: 'p3-pos-1' + TENANT_NS });
    await api('/pos/carts/' + p3Cart1.json.id + '/items', 'POST', { variantId: p3VarId, qty: 1 });
    const p3Co1 = await api(
      '/pos/carts/' + p3Cart1.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 150000 }] },
      { 'Idempotency-Key': 'p3-co-1-' + nowSuffix() }
    );
    const p3InvNum1 = p3Co1.json?.invoice?.number as string;
    const p3OrdId1 = p3Co1.json?.order?.id as string;

    const p3GetInvByNum = await api('/invoices/' + encodeURIComponent(p3InvNum1), 'GET');
    check(
      'P3-H01: GET /invoices/:number resolves human-readable invoice number',
      p3GetInvByNum.status === 200 && p3GetInvByNum.json?.number === p3InvNum1,
      [p3GetInvByNum.status, p3GetInvByNum.json?.number]
    );

    const p3RetElev = await elevationToken();
    const p3RetByNum = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId: p3InvNum1,
        items: [{ variantId: p3VarId, qty: 1, reason: 'P3 full return by invoice number' }],
        refundMethod: 'cash'
      },
      { 'X-Elevation-Token': p3RetElev }
    );
    const p3OrdAfterRet = await api('/orders/' + p3OrdId1, 'GET');
    check(
      'P3-H01 & P3-M02: POS return by invoice number succeeds, decrements paidPaisa to 0, and transitions order to returned',
      p3RetByNum.status === 201 &&
        p3OrdAfterRet.json?.paidPaisa === 0 &&
        p3OrdAfterRet.json?.status === 'returned',
      [p3RetByNum.status, p3OrdAfterRet.json?.paidPaisa, p3OrdAfterRet.json?.status]
    );

    // Create second POS sale and void by human-readable invoice number
    const p3Cart2 = await api('/pos/carts', 'POST', { device_id: 'p3-pos-2' + TENANT_NS });
    await api('/pos/carts/' + p3Cart2.json.id + '/items', 'POST', { variantId: p3VarId, qty: 1 });
    const p3Co2 = await api(
      '/pos/carts/' + p3Cart2.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 150000 }] },
      { 'Idempotency-Key': 'p3-co-2-' + nowSuffix() }
    );
    const p3InvNum2 = p3Co2.json?.invoice?.number as string;
    const p3VoidElev = await elevationToken();
    const p3VoidByNum = await api(
      '/invoices/' + encodeURIComponent(p3InvNum2) + '/void',
      'POST',
      { reason: 'Void by number test' },
      { 'X-Elevation-Token': p3VoidElev }
    );
    check(
      'P3-H01: POST /invoices/:number/void voids invoice by human-readable number',
      p3VoidByNum.status === 201 && p3VoidByNum.json?.voided === true,
      [p3VoidByNum.status, p3VoidByNum.json?.voided]
    );

    // P3-H02: Pickup OTP verification completes order from processing -> delivered
    const p3PickupCo = await api(
      '/s/' + TENANT_SLUG + '/checkout',
      'POST',
      {
        customer: { name: 'Pickup Buyer', phone: '03009998877', address: 'Pickup Counter' },
        payment: 'cod',
        items: [{ variantId: p3VarId, qty: 1 }]
      },
      { 'Idempotency-Key': 'p3-pickup-' + nowSuffix() }
    );
    const p3PickupOrdId = p3PickupCo.json?.order?.id as string;
    await api('/orders/' + p3PickupOrdId + '/status', 'POST', { to: 'confirmed' });
    await api('/orders/' + p3PickupOrdId + '/status', 'POST', { to: 'processing' });
    const issuedPickup = await api('/orders/' + p3PickupOrdId + '/pickup-code', 'POST', {});
    const badVerify = await api('/orders/' + p3PickupOrdId + '/pickup-code', 'POST', { code: '0000' });
    check(
      'P3-H02: invalid pickup OTP rejected with 400 INVALID_PICKUP_CODE',
      badVerify.status === 400 && badVerify.json?.code === 'INVALID_PICKUP_CODE',
      [badVerify.status, badVerify.json]
    );
    // DB-002: the failed-attempt counter must persist (committed outside the
    // rolled-back transaction), otherwise the 4-digit code is brute-forceable
    // with no accumulating penalty.
    const p3Attempts = await pgRows<{ pickup_attempts: number }>(
      'SELECT COALESCE(pickup_attempts, 0) AS pickup_attempts FROM shipments WHERE order_id = $1 AND tenant_id = $2',
      [p3PickupOrdId, TENANT]
    );
    check(
      'DB-002: failed pickup attempt counter persisted after wrong code',
      Number(p3Attempts[0]?.pickup_attempts ?? 0) >= 1,
      p3Attempts[0]?.pickup_attempts
    );
    const goodVerify = await api('/orders/' + p3PickupOrdId + '/pickup-code', 'POST', {
      code: issuedPickup.json?.code
    });
    check(
      'P3-H02: valid pickup OTP transitions processing order to delivered and records paidPaisa',
      goodVerify.status === 200 &&
        goodVerify.json?.verified === true &&
        goodVerify.json?.order?.status === 'delivered' &&
        goodVerify.json?.order?.paidPaisa === 150000,
      [goodVerify.status, goodVerify.json?.order?.status, goodVerify.json?.order?.paidPaisa]
    );

    // P3-H06: Staff role without X-Elevation-Token rejected on return approve/reject with 403 PIN_REQUIRED
    const p3StaffRetApprove = await api(
      '/returns/' + uuid() + '/approve',
      'POST',
      { restock: true, resolution: 'refund' },
      { 'X-Dev-Role': 'staff' }
    );
    check(
      'P3-H06: staff role without elevation token blocked on POST /returns/:id/approve (403 PIN_REQUIRED)',
      p3StaffRetApprove.status === 403 && p3StaffRetApprove.json?.code === 'PIN_REQUIRED',
      [p3StaffRetApprove.status, p3StaffRetApprove.json]
    );

    // P3-M01: Storefront & public API accept ?q= search query parameter
    const sfQueryRes = await api('/s/' + TENANT_SLUG + '/products?q=' + encodeURIComponent('Pass-3 Kurta'), 'GET');
    check(
      'P3-M01: GET /s/:slug/products?q= filters products by search query',
      sfQueryRes.status === 200 &&
        Array.isArray(sfQueryRes.json?.data) &&
        sfQueryRes.json.data.some((p: { id: string }) => p.id === p3Prod.json.id),
      [sfQueryRes.status, sfQueryRes.json?.data?.length]
    );

    // P3-M04: Dashboard KPIs include netSalesPaisa (ARCH-006: /reports/kpis collapsed)
    const p3Kpis = await api('/dashboard/kpis', 'GET');
    check(
      'P3-M04: GET /dashboard/kpis includes netSalesPaisa',
      p3Kpis.status === 200 && typeof p3Kpis.json?.netSalesPaisa === 'number',
      [p3Kpis.status, p3Kpis.json?.netSalesPaisa]
    );
    check(
      'cs-09: KPI snake_case keys are gone',
      p3Kpis.json?.net_sales_paisa === undefined && p3Kpis.json?.payment_mix === undefined,
      Object.keys(p3Kpis.json ?? {})
    );
    const p3LegacyKpis = await api('/reports/kpis', 'GET');
    check('P3-M04: legacy GET /reports/kpis removed (404)', p3LegacyKpis.status === 404, [p3LegacyKpis.status]);

  }
  }});

  sections.push({ name: '28', deps: ["27"], run: async () => {
    console.log('\n=== 28. Pass-4 Audit Remediation Verification ===');
  {
    // P4-H02: Customer JWT and Support Session JWT blocked on /auth/2fa/* and /auth/pin/verify
    const p4CustPhone = '0304' + String(1000000 + Math.floor(Math.random() * 8999999));
    const p4CustOtp = await api('/storefront/otp/request', 'POST', { slug: TENANT_SLUG, phone: p4CustPhone });
    const p4CustVer = await api('/storefront/otp/verify', 'POST', {
      slug: TENANT_SLUG,
      phone: p4CustPhone,
      code: p4CustOtp.json?.dev_code
    });
    const p4CustHeaders = { Authorization: 'Bearer ' + p4CustVer.json?.access_token };
    const p4Cust2faStatus = await api('/auth/2fa/status', 'GET', undefined, p4CustHeaders);
    check(
      'P4-H02: Customer JWT rejected on GET /auth/2fa/status (403 TOKEN_SCOPE_INVALID)',
      p4Cust2faStatus.status === 403 && p4Cust2faStatus.json?.code === 'TOKEN_SCOPE_INVALID',
      [p4Cust2faStatus.status, p4Cust2faStatus.json]
    );
    const p4Cust2faEnroll = await api('/auth/2fa/enroll', 'POST', {}, p4CustHeaders);
    check(
      'P4-H02: Customer JWT rejected on POST /auth/2fa/enroll (403 TOKEN_SCOPE_INVALID)',
      p4Cust2faEnroll.status === 403 && p4Cust2faEnroll.json?.code === 'TOKEN_SCOPE_INVALID',
      [p4Cust2faEnroll.status, p4Cust2faEnroll.json]
    );

    // P4-H03 & P4-M01: Full Return / Void reverses Customer LTV & Loyalty Points and nets payment_mix
    // Pin every call to THIS run's tenant: with no X-Dev-Tenant-Id the API
    // resolves a default tenant from the dev identity's memberships, which
    // earlier sections (user management) mutate — a shard can end up with the
    // checkout, the loyalty read and the customer read on different tenants.
    const p4H = { 'X-Dev-Tenant-Id': TENANT };
    const p4LtvPhone = '0300' + String(7000000 + Math.floor(Math.random() * 1999999));
    const p4Cart = await api('/pos/carts', 'POST', { device_id: 'e2e-p4-pos' + TENANT_NS }, p4H);
    const p4Items = await api('/pos/carts/' + p4Cart.json.id + '/items', 'POST', {
      variantId: p3VarId,
      qty: 1
    }, p4H);
    // The /customer DTO whitelists only `phone` — an extra `name` field is
    // rejected by the FORBID_NON_WHITELISTED strict-validation gate (CI), so
    // the attach 400'd, the cart kept no customerPhone, and the earn/LTV
    // checks saw a customer-less checkout.
    const p4Attach = await api('/pos/carts/' + p4Cart.json.id + '/customer', 'POST', {
      phone: p4LtvPhone
    }, p4H);
    const p4Chk = await api('/pos/carts/' + p4Cart.json.id + '/checkout', 'POST', {
      payments: [{ method: 'cash', amountPaisa: 150000 }]
    }, p4H);
    check('P4-H03: POS checkout succeeds for LTV/Loyalty reversal test', p4Chk.status === 201, p4Chk.status);
    const p4BalAfterSale = await api('/loyalty?phone=' + p4LtvPhone, 'GET', undefined, p4H);
    const p4PtsEarned = p4BalAfterSale.json?.balance ?? 0;
    // Diagnostics for the CI-only earned-0 failure: the earn depends on the
    // customer attach having stored cart.customerPhone — capture the attach
    // and items responses so a CI failure names the real cause.
    check(
      'P4-H03: POS checkout earned loyalty points (15)',
      p4PtsEarned === 15,
      {
        p4PtsEarned,
        attachStatus: p4Attach.status,
        attachBody: p4Attach.json,
        itemsStatus: p4Items.status,
        itemsBody: p4Items.json,
        cartId: p4Cart.json?.id,
        tenant: TENANT
      }
    );

    // Void the invoice and verify customer LTV and loyalty points are reversed
    const p4VoidElev = await elevationToken();
    const p4Void = await api(
      '/invoices/' + p4Chk.json.invoice.id + '/void',
      'POST',
      { reason: 'P4 reversal test' },
      { ...p4H, 'X-Elevation-Token': p4VoidElev }
    );
    check('P4-H03: Invoice void succeeds', p4Void.status === 201, p4Void.status);
    const p4BalAfterVoid = await api('/loyalty?phone=' + p4LtvPhone, 'GET', undefined, p4H);
    check(
      'P4-H03: Invoice void claws back earned loyalty points to 0',
      p4BalAfterVoid.status === 200 && p4BalAfterVoid.json?.balance === 0,
      p4BalAfterVoid.json
    );
    const p4CustList = await api('/customers?q=' + encodeURIComponent(p4LtvPhone), 'GET', undefined, p4H);
    const p4CustArr = Array.isArray(p4CustList.json?.data) ? p4CustList.json.data : [];
    const p4CustRec = p4CustArr.find((c: { phone: string }) => c.phone === p4LtvPhone);
    check(
      'P4-H03: Invoice void reverses customer totalSpentPaisa and totalOrders to 0',
      !!p4CustRec && p4CustRec.totalSpentPaisa === 0 && p4CustRec.totalOrders === 0,
      p4CustRec
    );

    // P4-M02: Customer merge updates orders.customer_snapshot->>'phone'
    const p4MergeSource = '0305' + String(1000000 + Math.floor(Math.random() * 3999999));
    const p4MergeTarget = '0305' + String(5000000 + Math.floor(Math.random() * 3999999));
    const p4MergeCheckout = await fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Merge Source', phone: p4MergeSource, address: 'Karachi' },
        payment: 'cod',
        items: [{ variantId: p3VarId, qty: 1 }]
      })
    });
    const p4MergeOrdJson = await p4MergeCheckout.json();
    await fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Merge Target', phone: p4MergeTarget, address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: p3VarId, qty: 1 }]
      })
    });
    const p4SrcLookup = await api('/customers?q=' + encodeURIComponent(p4MergeSource), 'GET');
    const p4TgtLookup = await api('/customers?q=' + encodeURIComponent(p4MergeTarget), 'GET');
    const p4SrcId = p4SrcLookup.json?.data?.[0]?.id;
    const p4TgtId = p4TgtLookup.json?.data?.[0]?.id;
    const p4MergeRes = await api('/customers/merge', 'POST', {
      keep_id: p4TgtId,
      merge_id: p4SrcId
    });
    check('P4-M02: POST /customers/merge succeeds', p4MergeRes.status === 201, [p4MergeRes.status, p4MergeRes.json]);
    const p4TargetOtp = await api('/storefront/otp/request', 'POST', { slug: TENANT_SLUG, phone: p4MergeTarget });
    const p4TargetVer = await api('/storefront/otp/verify', 'POST', {
      slug: TENANT_SLUG,
      phone: p4MergeTarget,
      code: p4TargetOtp.json?.dev_code
    });
    const p4TargetMe = await api('/storefront/me', 'GET', undefined, {
      Authorization: 'Bearer ' + p4TargetVer.json?.access_token
    });
    check(
      'P4-M02: Merged customer sees source phone orders in GET /storefront/me',
      p4TargetMe.status === 200 &&
        Array.isArray(p4TargetMe.json?.orders) &&
        p4TargetMe.json.orders.some((o: { number: string }) => o.number === p4MergeOrdJson?.order?.number),
      [p4TargetMe.status, p4TargetMe.json?.orders?.length]
    );

    // P4-4.12 / PERF-015: legacy raw-format phone rows still resolve through
    // the expression-indexed predicate normalize_pk_phone(<col>) = $2.
    const p4LegacyNorm = '0306' + String(1000000 + Math.floor(Math.random() * 3999999));
    const p4LegacyRaw = '0306-' + p4LegacyNorm.slice(4, 7) + '-' + p4LegacyNorm.slice(7);
    // checkout with the raw phone, then force the legacy stored format:
    const p4LegacyChk = await fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Legacy Row', phone: p4LegacyNorm, address: 'Sialkot' },
        payment: 'cod',
        items: [{ variantId: p3VarId, qty: 1 }]
      })
    });
    const p4LegacyOrd = await p4LegacyChk.json();
    const clientP4 = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await clientP4.connect();
    let p4IdxRows: { indexname: string; indisvalid: boolean }[] = [];
    try {
      if (p4LegacyOrd?.order?.number) {
        await clientP4.query(
          `UPDATE orders SET customer_snapshot = jsonb_set(customer_snapshot, '{phone}', to_jsonb($1::text), true) WHERE number = $2`,
          [p4LegacyRaw, p4LegacyOrd.order.number]
        );
      }
      const idxRes = await clientP4.query(
        `SELECT i.indexname, x.indisvalid
           FROM pg_indexes i
           JOIN pg_class c ON c.relname = i.indexname
           JOIN pg_index x ON x.indexrelid = c.oid
          WHERE i.indexname IN ('orders_tenant_normphone_idx', 'customers_tenant_normphone_idx', 'return_requests_tenant_normphone_idx')`
      );
      p4IdxRows = idxRes.rows;
    } finally {
      await clientP4.end();
    }
    check(
      'P4-4.12: expression indexes exist and are valid for normalized-phone lookups',
      p4IdxRows.length === 3 && p4IdxRows.every((r: { indisvalid: boolean }) => r.indisvalid),
      p4IdxRows.map((r: { indexname: string }) => r.indexname)
    );
    // OTP with the normalized phone; /storefront/me must return the order
    // whose stored phone is the raw legacy format.
    const p4LegacyOtp = await api('/storefront/otp/request', 'POST', { slug: TENANT_SLUG, phone: p4LegacyNorm });
    const p4LegacyVer = await api('/storefront/otp/verify', 'POST', {
      slug: TENANT_SLUG,
      phone: p4LegacyNorm,
      code: p4LegacyOtp.json?.dev_code
    });
    const p4LegacyMe = await api('/storefront/me', 'GET', undefined, {
      Authorization: 'Bearer ' + p4LegacyVer.json?.access_token
    });
    check(
      'P4-4.12: legacy raw-format phone row resolves in GET /storefront/me',
      p4LegacyMe.status === 200 &&
        (p4LegacyMe.json?.orders ?? []).some((o: { number: string }) => o.number === p4LegacyOrd?.order?.number),
      [p4LegacyMe.status, p4LegacyMe.json?.orders?.length]
    );

    // P4-M03: Category update duplicate name returns 409 DUPLICATE_RESOURCE
    const p4CatA = await api('/categories', 'POST', { name: 'P4-Cat-A-' + nowSuffix() });
    const p4CatB = await api('/categories', 'POST', { name: 'P4-Cat-B-' + nowSuffix() });
    const p4CatCollision = await api('/categories/' + p4CatB.json.id, 'PATCH', {
      name: p4CatA.json.name
    });
    check(
      'P4-M03: PATCH /categories/:id with duplicate name returns 409 DUPLICATE_RESOURCE',
      p4CatCollision.status === 409 && p4CatCollision.json?.code === 'DUPLICATE_RESOURCE',
      [p4CatCollision.status, p4CatCollision.json]
    );

    // P4-M04: GET /s/:slug/products/:productId returns single product for deep links
    const p4SingleProd = await api('/s/' + TENANT_SLUG + '/products/' + p3ProdId, 'GET');
    check(
      'P4-M04: GET /s/:slug/products/:productId resolves deep-linked product',
      p4SingleProd.status === 200 && p4SingleProd.json?.id === p3ProdId,
      [p4SingleProd.status, p4SingleProd.json?.id]
    );

    // P4-4.22 / DB-020: POS+storefront concurrent checkout on one tenant is a
    // concurrency smoke test (the deterministic regression gate is the unit
    // call-order check). All three legs target the SAME tenant (e2e-shop) and
    // a FRESH product so downstream stock-count assertions on earlier
    // variants stay intact; phone-less POS carts never construct the
    // residual customer-row/sequence lock cycle.
    const p4ConcProd = await api('/products', 'POST', {
      name: 'DB-020 Concurrency Kameez',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: 'DB020-' + nowSuffix(), pricePaisa: 100000, stock: 10 }]
    });
    const p4ConcVarId = p4ConcProd.json?.variants?.[0]?.id ?? '';
    const p4CartA = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    const p4CartB = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    await api('/pos/carts/' + p4CartA.json?.id + '/items', 'POST', { variantId: p4ConcVarId, qty: 1 });
    await api('/pos/carts/' + p4CartB.json?.id + '/items', 'POST', { variantId: p4ConcVarId, qty: 1 });
    const p4ConcResults = await Promise.all([
      api(
        '/pos/carts/' + p4CartA.json?.id + '/checkout',
        'POST',
        { payments: [{ method: 'cash', amountPaisa: 100000 }] },
        { 'Idempotency-Key': uuid() }
      ),
      api(
        '/pos/carts/' + p4CartB.json?.id + '/checkout',
        'POST',
        { payments: [{ method: 'cash', amountPaisa: 100000 }] },
        { 'Idempotency-Key': uuid() }
      ),
      fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() },
        body: JSON.stringify({
          customer: { name: 'Concurrent Buyer', phone: '03017778888', address: 'Lahore' },
          payment: 'cod',
          items: [{ variantId: p4ConcVarId, qty: 1 }]
        })
      }).then(async (r) => ({ status: r.status, json: await r.json() }))
    ]);
    const p4ConcNumbers = p4ConcResults.map((r) => r.json?.order?.number).filter(Boolean);
    check(
      'P4-4.22: concurrent POS+storefront checkouts on one tenant all succeed with distinct order numbers',
      p4ConcResults.every((r) => r.status === 201) &&
        p4ConcNumbers.length === 3 &&
        new Set(p4ConcNumbers).size === 3,
      [p4ConcResults.map((r) => r.status), p4ConcNumbers]
    );

  }
  }});

  sections.push({ name: '29', deps: [], run: async () => {
    console.log('\n=== 29. Pass-5 Platform Hardening, Gateway Resilience, Presigned Media & Parity Verification ===');
  {

    // 1. PR4-01 & P5-B02: Multi-replica rate limit route tiering & table eviction helper
    await api('/auth/pin/status?phone=03001234567', 'GET');
    await api('/categories', 'GET');
    const clientSec29 = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await clientSec29.connect();
    let hasStrictBucket = false;
    let hasStandardBucket = false;
    let prunedCount = -1;
    try {
      let bucketRows = await clientSec29.query("SELECT key FROM rate_limit_buckets WHERE key LIKE '%:strict' OR key LIKE '%:standard'");
      hasStrictBucket = bucketRows.rows.some((r: { key: string }) => r.key.endsWith(':strict'));
      // PERF-001: the standard row arrives via the background delta sync
      // (RATE_LIMIT_SYNC_MS, default 10s), not the request path — earlier
      // sections' periodic flushes may already have created it, so this is a
      // presence check, not a proof that section 29's GET created the row.
      const deadline = Date.now() + 15_000;
      do {
        if (Date.now() >= deadline) break;
        bucketRows = await clientSec29.query("SELECT key FROM rate_limit_buckets WHERE key LIKE '%:standard'");
        hasStandardBucket = bucketRows.rows.some((r: { key: string }) => r.key.endsWith(':standard'));
        if (hasStandardBucket) break;
        await new Promise((r) => setTimeout(r, 500));
      } while (true);

      // P5-DB01 / PR4-01: verify prune_rate_limit_buckets function executes without SQL errors
      const pruneRes = await clientSec29.query("SELECT prune_rate_limit_buckets('0 seconds'::interval) AS pruned");
      prunedCount = Number(pruneRes.rows[0]?.pruned ?? 0);
    } finally {
      await clientSec29.end();
    }
    check(
      'P5-B02 & PR4-01: strict tier tracked immediately; standard row present via background delta sync',
      hasStrictBucket && hasStandardBucket,
      { hasStrictBucket, hasStandardBucket }
    );
    check(
      'P5-B02 & PR4-01: Migration 025 prune_rate_limit_buckets executes cleanly',
      prunedCount >= 0,
      prunedCount
    );

    // 2. PR4-01 & P5-B03/B04: OTP 60-second cooldown enforcement & atomic verification lock
    const p5CooldownPhone = '0309' + String(1000000 + Math.floor(Math.random() * 8999999));
    const p5Otp1 = await api('/auth/otp/request', 'POST', { phone: p5CooldownPhone, purpose: 'login' });
    check('P5-B03: First OTP request succeeds (201)', p5Otp1.status === 201, p5Otp1.status);
    const p5Otp2 = await api('/auth/otp/request', 'POST', { phone: p5CooldownPhone, purpose: 'login' });
    check(
      'P5-B03: Immediate second OTP request within 60s rejected with 429',
      p5Otp2.status === 429,
      [p5Otp2.status, p5Otp2.json]
    );

    // DB-005: 8 parallel requests for the SAME phone serialize on the per-phone
    // advisory lock — exactly one 201, the other seven 429 (cooldown).
    const p5ConcurrentPhone = '0307' + String(1000000 + Math.floor(Math.random() * 8999999));
    const concurrentOtp = await Promise.all(
      Array.from({ length: 8 }, () =>
        api('/auth/otp/request', 'POST', { phone: p5ConcurrentPhone, purpose: 'login' })
      )
    );
    const concurrentOk = concurrentOtp.filter((r) => r.status === 201).length;
    const concurrent429 = concurrentOtp.filter((r) => r.status === 429).length;
    check(
      'DB-005: 8 parallel OTP requests for one phone yield exactly one 201 and seven 429',
      concurrentOk === 1 && concurrent429 === 7,
      { concurrentOk, concurrent429, statuses: concurrentOtp.map((r) => r.status) }
    );

    // P5-B04: Atomic attempt locking (3 wrong codes lock out the challenge)
    const p5WrongPhone = '0308' + String(1000000 + Math.floor(Math.random() * 8999999));
    const p5WrongReq = await api('/auth/otp/request', 'POST', { phone: p5WrongPhone, purpose: 'pos_sensitive' });
    check('P5-B04: OTP request for lockout test succeeds', p5WrongReq.status === 201, p5WrongReq.status);
    await api('/auth/pin/verify', 'POST', { phone: p5WrongPhone, pin: '000000', purpose: 'pos_sensitive' });
    await api('/auth/pin/verify', 'POST', { phone: p5WrongPhone, pin: '000001', purpose: 'pos_sensitive' });
    await api('/auth/pin/verify', 'POST', { phone: p5WrongPhone, pin: '000002', purpose: 'pos_sensitive' });
    const p5LockedOut = await api('/auth/pin/verify', 'POST', {
      phone: p5WrongPhone,
      pin: p5WrongReq.json?.devCode,
      purpose: 'pos_sensitive'
    });
    check(
      'P5-B04: 4th attempt after 3 failures is locked out even with correct code',
      p5LockedOut.status === 401 && p5LockedOut.json?.code === 'PIN_INVALID',
      [p5LockedOut.status, p5LockedOut.json]
    );

    // 3. PR4-03 & P5-B05: Catalog media validation & presigned URL endpoint
    const p5BadUrlProd = await api('/products', 'POST', {
      name: 'Bad Media Product 1',
      taxClass: 'std',
      images: ['ftp://malicious.com/exploit.jpg'],
      variants: [{ sku: 'P5-BAD-1-' + nowSuffix(), pricePaisa: 100000, stock: 10 }]
    });
    check(
      'P5-B05: Product rejection on non-http(s) image URL (400)',
      p5BadUrlProd.status === 400,
      p5BadUrlProd.status
    );

    const p5BadExtProd = await api('/products', 'POST', {
      name: 'Bad Media Product 2',
      taxClass: 'std',
      images: ['https://storage.clothmarket.pk/malware.exe'],
      variants: [{ sku: 'P5-BAD-2-' + nowSuffix(), pricePaisa: 100000, stock: 10 }]
    });
    check(
      'P5-B05: Product rejection on invalid image extension .exe (400)',
      p5BadExtProd.status === 400,
      p5BadExtProd.status
    );

    const elevenImages = Array.from({ length: 11 }, (_, i) => `https://storage.clothmarket.pk/image-${i}.webp`);
    const p5ElevenProd = await api('/products', 'POST', {
      name: 'Bad Media Product 3',
      taxClass: 'std',
      images: elevenImages,
      variants: [{ sku: 'P5-BAD-3-' + nowSuffix(), pricePaisa: 100000, stock: 10 }]
    });
    check(
      'P5-B05: Product rejection on >10 images (400 ArrayMaxSize)',
      p5ElevenProd.status === 400,
      p5ElevenProd.status
    );

    // SYS5-WEB-001 negative path: an otherwise-valid image URL whose host is
    // outside the media allowlist must be rejected with the explicit message.
    const p5BadHostProd = await api('/products', 'POST', {
      name: 'Bad Media Product 4',
      taxClass: 'std',
      images: ['https://example.com/not-allowed.jpg'],
      variants: [{ sku: 'P5-BAD-4-' + nowSuffix(), pricePaisa: 100000, stock: 10 }]
    });
    check(
      'P5-B05: Product rejection on non-allowlisted image host (400 SYS5-WEB-001)',
      p5BadHostProd.status === 400 && /Image URL host is not allowed/.test(JSON.stringify(p5BadHostProd.json)),
      [p5BadHostProd.status, JSON.stringify(p5BadHostProd.json).slice(0, 180)]
    );

    const p5Presigned = await api('/catalog/media/presigned-url', 'POST', {
      filename: 'summer-kurta-front.webp',
      contentType: 'image/webp',
      sizeBytes: 102400
    });
    const p5Upload = p5Presigned.json?.uploadUrl ?? p5Presigned.json?.upload_url;
    const p5Public = p5Presigned.json?.publicUrl ?? p5Presigned.json?.public_url;
    check(
      'P5-B05: POST /catalog/media/presigned-url returns upload_url and public_url',
      p5Presigned.status === 201 &&
        typeof p5Upload === 'string' &&
        typeof p5Public === 'string' &&
        p5Public.includes('.webp') &&
        p5Public.includes('products/'),
      [p5Presigned.status, p5Presigned.json]
    );

    // 4. P5-DB01: Migration 025 outbox_retry(uuid) execution without locked_at/locked_by errors
    const dummyEventId = uuid();
    await pg(
      `INSERT INTO outbox_events (id, tenant_id, kind, payload, status, attempts, next_attempt_at, created_at, updated_at)
       VALUES ($1, $2, 'notification', '{"test": true}'::jsonb, 'failed', 5, now() - interval '1 hour', now(), now())`,
      [dummyEventId, TENANT]
    );
    const retryRes = await api('/admin/outbox/' + dummyEventId + '/retry', 'POST', {}, {
      'X-Dev-Role': 'admin',
      'X-Dev-User-Id': 'admin-user',
      ...(DEV_ADMIN_TOKEN ? { 'X-Dev-Admin-Token': DEV_ADMIN_TOKEN } : {})
    });
    check(
      'P5-DB01: POST /admin/outbox/:id/retry executes outbox_retry cleanly without column errors',
      retryRes.status === 201 && retryRes.json?.retried === true,
      [retryRes.status, retryRes.json]
    );
    let eventStatusAfter = '';
    let eventAttemptsAfter = -1;
    const clientEv = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await clientEv.connect();
    try {
      const evRow = await clientEv.query('SELECT status, attempts FROM outbox_events WHERE id = $1', [dummyEventId]);
      eventStatusAfter = evRow.rows[0]?.status;
      eventAttemptsAfter = Number(evRow.rows[0]?.attempts);
    } finally {
      await clientEv.end();
    }
    check(
      'P5-DB01: outbox_retry resets event status to pending and attempts to 0',
      // outbox_retry sets next_attempt_at = now(), so the worker may claim
      // (attempts → 1, still 'pending') and complete (status → done) before
      // this read lands — any of the three observations proves the reset
      // made the event claimable again. The intermediate state is common
      // when parallel e2e shards keep the worker busy.
      (eventStatusAfter === 'pending' && eventAttemptsAfter === 0) ||
        (eventStatusAfter === 'pending' && eventAttemptsAfter === 1) ||
        (eventStatusAfter === 'done' && eventAttemptsAfter === 1),
      { eventStatusAfter, eventAttemptsAfter }
    );

    // 5. PR4-02 & P5-B06: Courier & SMS Gateway boundary resilience
    const p5Prod = await api('/products', 'POST', {
      name: 'Pass-5 Gateway Kurta',
      taxClass: 'std',
      status: 'active',
      // Success-path image fixture must satisfy BOTH @IsUrl (TLD required —
      // localhost fails) and IMAGE_HOST_ALLOWLIST_RE (S3 host/localhost/
      // PUBLIC_MEDIA_BASE_URL — example.com fails); the default S3 host is
      // the only host that passes both. A 400 here silently cascades into
      // variantId === undefined and every later checkout step.
      images: ['https://storage.clothmarket.pk/e2e/p5-item.webp'],
      variants: [{ sku: 'P5-GATEWAY-' + nowSuffix(), pricePaisa: 250000, stock: 20 }]
    });
    const p5VarId = p5Prod.json?.variants?.[0]?.id;
    // TEMP-DEBUG (CI checkout-1 triage): surface the product-create result.
    console.log('[debug] p5Prod status=' + p5Prod.status + ' variantId=' + p5VarId + ' body=' + JSON.stringify(p5Prod.json).slice(0, 200));
    const p5CustPhone = '03009991234';
    const p5CheckoutRes = await fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'p5-chk-' + nowSuffix() },
      body: JSON.stringify({
        customer: { name: 'P5 Resilience Buyer', phone: p5CustPhone, address: 'Islamabad' },
        payment: 'cod',
        items: [{ variantId: p5VarId, qty: 2 }]
      })
    });
    const p5Checkout = await p5CheckoutRes.json();
    // TEMP-DEBUG (CI checkout-1 triage): surface the checkout result.
    console.log('[debug] p5Checkout1 status=' + p5CheckoutRes.status + ' body=' + JSON.stringify(p5Checkout).slice(0, 300));
    const p5OrderId = p5Checkout?.order?.id;
    const p5OrderNumber = p5Checkout?.order?.number;
    await api('/orders/' + p5OrderId + '/status', 'POST', { to: 'confirmed' });
    await api('/orders/' + p5OrderId + '/status', 'POST', { to: 'processing' });

    const p5Fulfill = await api('/orders/' + p5OrderId + '/fulfill', 'POST', {
      courier: 'trax',
      tracking_no: 'TRX-P5-TEST-99'
    });
    check(
      'PR4-02 & P5-B06: POST /orders/:id/fulfill succeeds with resilient courier fallback',
      p5Fulfill.status === 200 && (p5Fulfill.json?.order?.status === 'shipped' || p5Fulfill.json?.status === 'shipped'),
      [p5Fulfill.status, p5Fulfill.json]
    );

    // Return requests require a delivered order (F-26 / migration 027).
    await api('/orders/' + p5OrderId + '/cod-delivered', 'POST', { cod_amount_paisa: 500000 });

    // 6. R2: Return Requests API Lifecycle & Status Filtering
    const trackRes = await fetch(BASE + '/track/' + p5OrderNumber + '?phone=' + p5CustPhone + '&slug=' + TENANT_SLUG);
    const trackJson = await trackRes.json();
    const orderItemId = trackJson.items?.[0]?.orderItemId;

    const p5RetReq = await fetch(BASE + '/returns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_number: p5OrderNumber,
        phone: p5CustPhone,
        order_item_id: orderItemId,
        qty: 1,
        reason: 'Wrong size',
        // Order numbers are per-tenant sequences — the slug disambiguates
        // across parallel shard namespaces (the storefront always sends it).
        slug: TENANT_SLUG
      })
    });
    const p5RetReqJson = await p5RetReq.json();
    check(
      'R2: Customer creates return request via POST /returns (201)',
      p5RetReq.status === 201 && p5RetReqJson.ok === true && !!p5RetReqJson.id,
      [p5RetReq.status, p5RetReqJson]
    );
    const p5ReturnId = p5RetReqJson.id;

    const p5ListPending = await api('/returns?status=pending', 'GET');
    const returnList = Array.isArray(p5ListPending.json) ? p5ListPending.json : p5ListPending.json?.data;
    check(
      'R2: GET /returns lists tenant returns and filters by status=pending',
      p5ListPending.status === 200 &&
        Array.isArray(returnList) &&
        returnList.some((r: { id: string }) => r.id === p5ReturnId),
      returnList?.length
    );
    const p5BadStatus = await api('/returns?status=invalid_status', 'GET');
    check(
      'R2: GET /returns?status=invalid returns 400 INVALID_STATUS',
      p5BadStatus.status === 400 && p5BadStatus.json?.code === 'INVALID_STATUS',
      [p5BadStatus.status, p5BadStatus.json]
    );

    const p5RetApprove = await api('/returns/' + p5ReturnId + '/approve', 'POST', {
      resolution: 'refund',
      restock: true
    });
    check(
      'R2: POST /returns/:id/approve with resolution=refund and restock=true succeeds (201)',
      p5RetApprove.status === 201 && p5RetApprove.json?.approved === true,
      [p5RetApprove.status, p5RetApprove.json]
    );

    const p5CheckoutRes2 = await fetch(BASE + '/s/' + TENANT_SLUG + '/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'p5-chk2-' + nowSuffix() },
      body: JSON.stringify({
        customer: { name: 'P5 Resilience Buyer 2', phone: p5CustPhone, address: 'Islamabad' },
        payment: 'cod',
        items: [{ variantId: p5VarId, qty: 1 }]
      })
    });
    const p5Checkout2 = await p5CheckoutRes2.json();
    const p5OrderId2 = p5Checkout2?.order?.id;
    const p5OrderNumber2 = p5Checkout2?.order?.number;
    // Deliver the second order too — return requests require delivered status.
    await api('/orders/' + p5OrderId2 + '/status', 'POST', { to: 'confirmed' });
    await api('/orders/' + p5OrderId2 + '/status', 'POST', { to: 'processing' });
    await api('/orders/' + p5OrderId2 + '/fulfill', 'POST', { courier: 'trax', tracking_no: 'TRX-P5-TEST-100' });
    await api('/orders/' + p5OrderId2 + '/cod-delivered', 'POST', { cod_amount_paisa: 250000 });
    const trackRes2 = await fetch(BASE + '/track/' + p5OrderNumber2 + '?phone=' + p5CustPhone + '&slug=' + TENANT_SLUG);
    const trackJson2 = await trackRes2.json();
    const orderItemId2 = trackJson2.items?.[0]?.orderItemId;

    const p5RetReq2 = await fetch(BASE + '/returns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_number: p5OrderNumber2,
        phone: p5CustPhone,
        order_item_id: orderItemId2,
        qty: 1,
        reason: 'Changed mind',
        slug: TENANT_SLUG
      })
    });
    const p5RetReq2Json = await p5RetReq2.json();
    const p5ReturnId2 = p5RetReq2Json.id;

    const p5RetReject = await api('/returns/' + p5ReturnId2 + '/reject', 'POST', {
      note: 'Item shows signs of wear and tag missing'
    });
    check(
      'R2: POST /returns/:id/reject with audit note succeeds (201)',
      p5RetReject.status === 201 && p5RetReject.json?.rejected === true,
      [p5RetReject.status, p5RetReject.json]
    );

    // 7. R2: Manager-elevated Variant Stock Adjustments (allow_negative: true)
    const p5StockProd = await api('/products', 'POST', {
      name: 'Pass-5 Negative Stock Kurta',
      taxClass: 'std',
      status: 'active',
      variants: [{ sku: 'P5-STOCK-' + nowSuffix(), pricePaisa: 200000, stock: 20 }]
    });
    const p5StockVarId = p5StockProd.json?.variants?.[0]?.id;

    const p5NegElevToken = await elevationToken();
    const p5NegWithoutFlag = await api(
      '/products/' + p5StockProd.json.id + '/variants/' + p5StockVarId + '/stock/adjust',
      'POST',
      { delta: -25, reason: 'damaged', allow_negative: false },
      { 'X-Elevation-Token': p5NegElevToken }
    );
    check(
      'R2: Driving stock negative without allow_negative flag returns 409 STOCK_INSUFFICIENT',
      p5NegWithoutFlag.status === 409 && p5NegWithoutFlag.json?.code === 'STOCK_INSUFFICIENT',
      [p5NegWithoutFlag.status, p5NegWithoutFlag.json]
    );

    const p5NegElevToken2 = await elevationToken();
    const p5NegWithFlag = await api(
      '/products/' + p5StockProd.json.id + '/variants/' + p5StockVarId + '/stock/adjust',
      'POST',
      { delta: -25, reason: 'damaged', allow_negative: true },
      { 'X-Elevation-Token': p5NegElevToken2 }
    );
    check(
      'R2: Manager elevation token + allow_negative: true successfully drives stock negative',
      p5NegWithFlag.status === 201 && p5NegWithFlag.json?.stock === -5,
      [p5NegWithFlag.status, p5NegWithFlag.json]
    );
  }

  }});

  sections.push({ name: '29b', deps: [], run: async () => {
  // 29b. shp-03 (2.16): courier catalog, booking persistence, pack list & failure surfacing
  console.log('\n=== 29b. Courier catalog & booking persistence (shp-03) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    // Self-heal: re-enable the seeded 'tcs' row before asserting (a prior
    // run could have left it disabled; ON CONFLICT DO NOTHING never restores).
    await api('/shipping/couriers', 'POST', { code: 'tcs', name: 'TCS', enabled: true }, demHeaders);
    const catList = await api('/shipping/couriers', 'GET', undefined, demHeaders);
    check(
      'shp-03: GET /shipping/couriers returns the 049-seeded catalog (tcs enabled, leopard disabled)',
      catList.status === 200 &&
        Array.isArray(catList.json) &&
        catList.json.some((p: { code: string; enabled: boolean }) => p.code === 'tcs' && p.enabled === true) &&
        catList.json.some((p: { code: string; enabled: boolean }) => p.code === 'leopard' && p.enabled === false),
      catList.json
    );

    const created = await api(
      '/shipping/couriers',
      'POST',
      { code: 'e2e-gw', name: 'E2E Gateway', enabled: true, base_url: 'http://127.0.0.1:9/book' },
      demHeaders
    );
    check('shp-03: POST /shipping/couriers upserts a provider', created.status === 201 && created.json?.code === 'e2e-gw', [created.status, created.json]);
    const providerId = created.json?.id ?? '';

    // Review fix: https + private address — the protocol branch is skipped
    // and the PRIVATE-ADDRESS branch of the SSRF guard is exercised (an http
    // URL would be rejected by the protocol check first).
    const badUrl = await api(
      '/shipping/couriers',
      'POST',
      { code: 'e2e-bad', name: 'Bad', base_url: 'https://192.168.1.50/book' },
      demHeaders
    );
    check(
      'shp-03: courier base_url targeting a private address is rejected at save time',
      badUrl.status === 400 && badUrl.json?.code === 'COURIER_URL_INVALID',
      [badUrl.status, badUrl.json?.code]
    );

    const prod = await api(
      '/products',
      'POST',
      {
        name: 'shp03 Ship ' + nowSuffix(),
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: 'SHP03-' + nowSuffix(), pricePaisa: 120000, stock: 5 }]
      },
      demHeaders
    );
    const variantId = prod.json?.variants?.[0]?.id ?? '';
    const chk = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Pack List Buyer', phone: '03009991111', address: 'Karachi' },
        payment: 'cod',
        items: [{ variantId, qty: 2 }]
      })
    });
    // Review fix: assert each precondition at the step that enforces it.
    check('shp-03: storefront checkout created the pack-list order', chk.status === 201, chk.status);
    const orderId = (await chk.json())?.order?.id;
    const st1 = await api('/orders/' + orderId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    const st2 = await api('/orders/' + orderId + '/status', 'POST', { to: 'processing' }, demHeaders);
    check('shp-03: order moved to processing', st1.status === 200 && st2.status === 200 && st2.json?.status === 'processing', [st1.status, st2.status]);
    const ful = await api('/orders/' + orderId + '/fulfill', 'POST', { courier: 'e2e-gw', tracking_no: 'SHP03-MANUAL-1' }, demHeaders);
    check(
      'shp-03: fulfill with a failing gateway still ships but surfaces courierBooking.warning',
      ful.status === 200 &&
        ful.json?.order?.status === 'shipped' &&
        ful.json?.courierBooking?.booked === false &&
        typeof ful.json?.courierBooking?.warning === 'string' &&
        ful.json.courierBooking.warning.length > 0,
      [ful.status, ful.json]
    );
    const ship = await api('/orders/' + orderId + '/shipment', 'GET', undefined, demHeaders);
    check(
      'shp-03: shipment persists the failed booking (booking_warning) with manual tracking',
      ship.status === 200 &&
        ship.json?.trackingNo === 'SHP03-MANUAL-1' &&
        ship.json?.bookingStatus === 'failed' &&
        typeof ship.json?.bookingWarning === 'string',
      [ship.status, ship.json]
    );
    const pack = await api('/orders/' + orderId + '/pack-list', 'GET', undefined, demHeaders);
    check(
      'shp-03: pack list returns customer, courier, and line items',
      pack.status === 200 &&
        !!pack.json?.order_number &&
        Array.isArray(pack.json?.items) &&
        pack.json.items.length === 1 &&
        pack.json.items[0].qty === 2 &&
        pack.json.customer?.address === 'Karachi' &&
        pack.json.tracking_no === 'SHP03-MANUAL-1',
      [pack.status, pack.json]
    );
    const missingShip = await api('/orders/00000000-0000-4000-8000-00000000dead/shipment', 'GET', undefined, demHeaders);
    check('shp-03: GET /orders/:id/shipment returns 404 SHIPMENT_NOT_FOUND when absent', missingShip.status === 404 && missingShip.json?.message === 'SHIPMENT_NOT_FOUND', [missingShip.status, missingShip.json]);

    const off = await api('/shipping/couriers/' + providerId, 'PATCH', { enabled: false }, demHeaders);
    check('shp-03: PATCH /shipping/couriers/:id disables the provider', off.status === 200 && off.json?.enabled === false, [off.status, off.json]);
    const chk2 = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Pack List Buyer 2', phone: '03009992222', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId, qty: 1 }]
      })
    });
    check('shp-03: second storefront checkout created', chk2.status === 201, chk2.status);
    const orderId2 = (await chk2.json())?.order?.id;
    const st3 = await api('/orders/' + orderId2 + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    const st4 = await api('/orders/' + orderId2 + '/status', 'POST', { to: 'processing' }, demHeaders);
    check('shp-03: second order moved to processing', st3.status === 200 && st4.status === 200, [st3.status, st4.status]);
    const ful2 = await api('/orders/' + orderId2 + '/fulfill', 'POST', { courier: 'e2e-gw', tracking_no: 'SHP03-MANUAL-2' }, demHeaders);
    const ship2 = await api('/orders/' + orderId2 + '/shipment', 'GET', undefined, demHeaders);
    check(
      'shp-03: disabled provider fulfills without any booking attempt or warning',
      ful2.status === 200 &&
        (ful2.json?.courierBooking ?? null) === null &&
        ship2.status === 200 &&
        (ship2.json?.bookingWarning ?? null) === null &&
        (ship2.json?.bookingStatus ?? null) === null &&
        ship2.json?.trackingNo === 'SHP03-MANUAL-2',
      [ful2.status, ful2.json, ship2.json]
    );
  }
  // shp-03 note: only the fulfill/shipment assertions are branch-agnostic
  // (ECONNREFUSED vs SSRF rejection); the POST /shipping/couriers 201 check
  // with the loopback base_url requires NODE_ENV=development, which the
  // suite's documented premises guarantee.
  }});

  sections.push({ name: '30', deps: [], run: async () => {
  // 30. Local media upload (S3-free path) + static serving via /uploads/
  console.log('\n=== 30. Local Media Upload & Static File Serving ===');
  {
    const mediaBoundary = '----clothmarketE2E' + nowSuffix();
    const png1x1 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
      0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
      0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
    ]);

    // Hand-rolled multipart body: avoids global FormData/Blob quirks and
    // keeps the script dependency-free.
    const toBody = (b: Buffer): Uint8Array<ArrayBuffer> => {
      const u = new Uint8Array(b.length);
      u.set(b);
      return u;
    };
    const mediaPart = (filename: string, contentType: string, data: Buffer): Uint8Array<ArrayBuffer> => {
      const head = Buffer.from(
        '--' + mediaBoundary + '\r\n' +
          'Content-Disposition: form-data; name="file"; filename="' + filename + '"\r\n' +
          'Content-Type: ' + contentType + '\r\n\r\n',
        'utf8'
      );
      return toBody(Buffer.concat([head, data, Buffer.from('\r\n--' + mediaBoundary + '--\r\n', 'utf8')]));
    };
    const mediaHeaders = {
      'Content-Type': 'multipart/form-data; boundary=' + mediaBoundary,
      'X-Dev-Tenant-Id': TENANT,
      'X-Dev-User-Id': USER
    };

    // 1. Upload a small valid PNG and assert the 201 response shape.
    const uploadRes = await fetch(BASE + '/catalog/media/upload', {
      method: 'POST',
      headers: mediaHeaders,
      body: mediaPart('e2e-1x1.png', 'image/png', png1x1)
    });
    const uploadJson = await uploadRes.json();
    check(
      'local media: POST /catalog/media/upload stores PNG and returns url/storageKey/contentType/sizeBytes (201)',
      uploadRes.status === 201 &&
        typeof uploadJson?.url === 'string' &&
        uploadJson.url.includes('/uploads/tenants/' + TENANT + '/') &&
        uploadJson.url.endsWith('/' + uploadJson.storageKey) &&
        uploadJson.storageKey === 'tenants/' + TENANT + '/' + uploadJson.url.split('/').pop() &&
        uploadJson.contentType === 'image/png' &&
        uploadJson.sizeBytes === png1x1.length,
      [uploadRes.status, uploadJson]
    );

    // 2. Fetch the returned url and assert identical bytes + content-type.
    const serveRes = await fetch(uploadJson?.url);
    const serveBytes = Buffer.from(await serveRes.arrayBuffer());
    check(
      'local media: uploaded file served at /uploads/... with content-type image/png and identical bytes',
      serveRes.status === 200 &&
        (serveRes.headers.get('content-type') ?? '').startsWith('image/png') &&
        serveBytes.equals(png1x1),
      [serveRes.status, serveRes.headers.get('content-type'), serveBytes.length]
    );

    // 3. text/plain content type is rejected with 400.
    const badTypeRes = await fetch(BASE + '/catalog/media/upload', {
      method: 'POST',
      headers: mediaHeaders,
      body: mediaPart('notes.txt', 'text/plain', Buffer.from('not an image', 'utf8'))
    });
    check(
      'local media: text/plain upload rejected (400)',
      badTypeRes.status === 400,
      [badTypeRes.status, await badTypeRes.json()]
    );

    // 4. Files over the 5MB cap are rejected by multer with 413.
    const bigRes = await fetch(BASE + '/catalog/media/upload', {
      method: 'POST',
      headers: mediaHeaders,
      body: mediaPart('huge.png', 'image/png', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))
    });
    check(
      'local media: upload larger than 5MB rejected (413)',
      bigRes.status === 413,
      [bigRes.status, await bigRes.json()]
    );

    // 5. Missing file field is rejected with 400.
    const missingRes = await fetch(BASE + '/catalog/media/upload', {
      method: 'POST',
      headers: mediaHeaders,
      body: toBody(Buffer.from('--' + mediaBoundary + '--\r\n', 'utf8'))
    });
    check(
      'local media: upload without the file field rejected (400)',
      missingRes.status === 400,
      [missingRes.status, await missingRes.json()]
    );

    // 6. Anonymous upload (no owner identity) is rejected with 403.
    const anonRes = await fetch(BASE + '/catalog/media/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + mediaBoundary },
      body: mediaPart('anon.png', 'image/png', png1x1)
    });
    check(
      'local media: upload without owner identity rejected (403)',
      anonRes.status === 403,
      [anonRes.status, await anonRes.json()]
    );
  }
  }});

  sections.push({ name: '31', deps: [], run: async () => {
  // 31. Notifications read lifecycle + in_app inbox (E12)
  console.log('\n=== 31. Notifications read lifecycle (E12) ===');
  {
    // Fresh minimal storefront checkout so the in_app order_placed record is
    // deterministic for the TENANT tenant (shop slug e2e-shop).
    const nfSku = 'E12-NF-' + nowSuffix();
    const nfProd = await api('/products', 'POST', {
      name: 'E12 Notifications Item',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: nfSku, pricePaisa: 95000, stock: 3 }]
    });
    const nfVariant = nfProd.json?.variants?.[0]?.id ?? '';
    const nfPhone = '0309' + String(10000000 + Math.floor(Math.random() * 89999999));
    const nfCheckout = await api('/s/' + TENANT_SLUG + '/checkout', 'POST', {
      customer: { name: 'E12 Notifications Buyer', phone: nfPhone, address: 'Karachi' },
      payment: 'cod',
      items: [{ variantId: nfVariant, qty: 1 }]
    });
    const nfOrderNumber = nfCheckout.json?.order?.number;

    // 1. unread filter + in_app wiring: the checkout must produce an unread
    // in_app order_placed record carrying readAt/createdAt.
    const nfUnread = await api('/notifications?unread=true&limit=100');
    const nfInApp = Array.isArray(nfUnread.json)
      ? nfUnread.json.find(
          (n: { channel: string; template: string; payload: { order?: string }; readAt: string | null; createdAt: string }) =>
            n.channel === 'in_app' &&
            n.template === 'order_placed' &&
            n.payload?.order === nfOrderNumber
        )
      : undefined;
    check(
      'E12 GET /notifications?unread=true includes in_app order_placed with readAt null + createdAt',
      !!nfInApp && nfInApp.readAt === null && typeof nfInApp.createdAt === 'string',
      [nfCheckout.status, nfUnread.status, nfInApp]
    );
    check(
      'SYS3-WEB-004: the in_app order_placed payload carries the public tracking link (no dangling Track: placeholder)',
      typeof nfInApp?.payload?.track === 'string' &&
        nfInApp.payload.track.includes('/track?t=') &&
        nfInApp.payload.track.length > 10,
      nfInApp?.payload
    );

    // SYS3-SEC-004 DB-path regression: rows older than the 10-minute window
    // but within 24h must still count toward the daily budget (the prune now
    // keeps 25h of history). Seed 20 rows 11-200 minutes old for a fresh
    // phone — the 60s cooldown and the 5-per-10min window both pass, so ONLY
    // the daily cap can fire.
    const dailyPhone = '0310' + String(10000000 + Math.floor(Math.random() * 89999999));
    for (let i = 0; i < 20; i++) {
      await pg(
        `INSERT INTO otp_rate_windows (phone, requested_at)
         VALUES ($1, now() - interval '1 minute' * $2)`,
        [dailyPhone, 11 + i * 9]
      );
    }
    const dailyReq = await api('/auth/otp/request', 'POST', { phone: dailyPhone, purpose: 'login' });
    check(
      'SYS3-SEC-004: DB-path daily OTP budget fires with 20 sends spread beyond the 10-minute window',
      dailyReq.status === 429 &&
        (dailyReq.json?.code === 'OTP_DAILY_LIMIT' || JSON.stringify(dailyReq.json).includes('OTP_DAILY_LIMIT')),
      [dailyReq.status, dailyReq.json]
    );
    await pg('DELETE FROM otp_rate_windows WHERE phone = $1', [dailyPhone]);

    // 2. unread-count reflects at least the two fresh checkout notifications.
    const count0 = await api('/notifications/unread-count');
    check('E12 GET /notifications/unread-count >= 1', count0.status === 200 && count0.json?.count >= 1, count0.json);

    // 3. mark one read → { id, readAt } with a non-null timestamp.
    const mark = await api('/notifications/' + nfInApp.id + '/read', 'POST');
    check(
      'E12 POST /notifications/:id/read returns { id, readAt }',
      mark.status === 201 && mark.json?.id === nfInApp.id && typeof mark.json?.readAt === 'string',
      mark.json
    );

    // 4. unread-count decrements by exactly one.
    const count1 = await api('/notifications/unread-count');
    check(
      'E12 unread-count decrements after marking one read',
      count1.json?.count === count0.json?.count - 1,
      [count0.json?.count, count1.json?.count]
    );

    // 5. read-all clears the rest and reports the affected count.
    const readAll = await api('/notifications/read-all', 'POST');
    check(
      'E12 POST /notifications/read-all returns { count } >= 1',
      readAll.status === 201 && typeof readAll.json?.count === 'number' && readAll.json.count >= 1,
      readAll.json
    );

    // 6. a second read-all is idempotent (count 0).
    const readAll2 = await api('/notifications/read-all', 'POST');
    check(
      'E12 second read-all returns count 0 (idempotent)',
      readAll2.status === 201 && readAll2.json?.count === 0,
      readAll2.json
    );
  }
  }});

  sections.push({ name: '32', deps: [], run: async () => {
  // 32. Label printing (E5: FR-BAR-005/006)
  console.log('\n=== 32. Label printing (E5: FR-BAR-005/006) ===');
  {
    const lblSku = 'E5-LBL-' + nowSuffix();
    const lblSku2 = 'E5-LBL2-' + nowSuffix();
    await api('/products', 'POST', {
      name: 'E5 Label Kameez — Embroidered Summer Collection',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: lblSku, pricePaisa: 149900, stock: 5 }]
    });
    await api('/products', 'POST', {
      name: 'E5 Label Kurta',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: lblSku2, pricePaisa: 80000, stock: 5 }]
    });

    const svgRes = await fetch(BASE + '/labels/' + encodeURIComponent(lblSku) + '?format=svg', {
      headers: { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER }
    });
    const svgText = await svgRes.text();
    check(
      'E5 GET /labels/:code?format=svg → 200 image/svg+xml containing SKU',
      svgRes.status === 200 &&
        (svgRes.headers.get('content-type') ?? '').startsWith('image/svg+xml') &&
        svgText.includes('<svg') &&
        svgText.includes(lblSku),
      [svgRes.status, svgRes.headers.get('content-type')]
    );

    const pdfRes = await fetch(BASE + '/labels/' + encodeURIComponent(lblSku) + '?format=pdf', {
      headers: { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER }
    });
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    check(
      'E5 GET /labels/:code?format=pdf → 200 %PDF- + attachment filename',
      pdfRes.status === 200 &&
        (pdfRes.headers.get('content-type') ?? '').startsWith('application/pdf') &&
        (pdfRes.headers.get('content-disposition') ?? '').includes('attachment') &&
        pdfBuf.subarray(0, 5).toString('latin1') === '%PDF-',
      [pdfRes.status, pdfRes.headers.get('content-disposition')]
    );

    const unknownCode = 'E5-NOPE-' + nowSuffix();
    const unknown = await api('/labels/' + encodeURIComponent(unknownCode));
    check(
      'E5 GET /labels/<unknown> → 404 LABEL_UNKNOWN_CODE with detail=code',
      unknown.status === 404 && unknown.json?.code === 'LABEL_UNKNOWN_CODE' && unknown.json?.detail === unknownCode,
      unknown.json
    );

    const fiftyOne = Array.from({ length: 51 }, (_, i) => 'E5-X-' + i);
    const tooBig = await api('/labels/batch', 'POST', { codes: fiftyOne });
    check(
      'E5 POST /labels/batch with 51 codes → 400 LABEL_BATCH_TOO_LARGE',
      tooBig.status === 400 && tooBig.json?.code === 'LABEL_BATCH_TOO_LARGE',
      tooBig.json
    );

    const batchRes = await fetch(BASE + '/labels/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER },
      body: JSON.stringify({ codes: [lblSku, lblSku2], format: 'pdf' })
    });
    const batchBuf = Buffer.from(await batchRes.arrayBuffer());
    check(
      'E5 POST /labels/batch with 2 known codes → 200 application/pdf (%PDF- header)',
      batchRes.status === 200 &&
        (batchRes.headers.get('content-type') ?? '').startsWith('application/pdf') &&
        batchBuf.subarray(0, 5).toString('latin1') === '%PDF-',
      [batchRes.status, batchRes.headers.get('content-type')]
    );

    const badCount = await api('/labels/' + encodeURIComponent(lblSku) + '?count=11');
    check(
      'E5 GET /labels/:code?count=11 → 400 VALIDATION_ERROR',
      badCount.status === 400 && badCount.json?.code === 'VALIDATION_ERROR',
      badCount.json
    );
  }
  }});

  sections.push({ name: '33', deps: [], run: async () => {
  // 33. Invoice PDF (E7: FR-INV-003)
  console.log('\n=== 33. Invoice PDF (E7: FR-INV-003) ===');
  {
    const invSku = 'E7-INV-' + nowSuffix();
    const invProd = await api('/products', 'POST', {
      name: 'E7 Invoice Kameez',
      taxClass: 'std',
      status: 'active',
      variants: [{ sku: invSku, pricePaisa: 200000, stock: 5 }]
    });
    const invVarId = invProd.json?.variants?.[0]?.id ?? '';
    const invCart = await api('/pos/carts', 'POST', { device_id: 'e7-inv-dev-' + TENANT_NS + nowSuffix() });
    await api('/pos/carts/' + invCart.json.id + '/items', 'POST', { variantId: invVarId, qty: 2 });
    await api('/pos/carts/' + invCart.json.id + '/customer', 'POST', { phone: '03009990000' });
    // 2 x 200000 + 17% GST = 468000
    const invCo = await api(
      '/pos/carts/' + invCart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 468000 }] },
      { 'Idempotency-Key': 'e7-inv-' + nowSuffix() }
    );
    const invNum = invCo.json?.invoice?.number ?? '';
    check('E7 checkout produced an invoice number', invCo.status === 201 && !!invNum, [invCo.status, invNum]);

    const pdfRes = await fetch(BASE + '/invoices/' + encodeURIComponent(invNum) + '/pdf?format=a4', {
      headers: { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER }
    });
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    const cd = pdfRes.headers.get('content-disposition') ?? '';
    check(
      'E7 GET /invoices/<number>/pdf → 200 application/pdf + attachment filename',
      pdfRes.status === 200 &&
        (pdfRes.headers.get('content-type') ?? '').startsWith('application/pdf') &&
        cd.includes('attachment') &&
        cd.includes(invNum),
      [pdfRes.status, cd]
    );
    check(
      'E7 invoice PDF body: %PDF- header, %%EOF footer, latin1 stream contains invoice number',
      pdfBuf.subarray(0, 5).toString('latin1') === '%PDF-' &&
        pdfBuf.toString('latin1').trimEnd().endsWith('%%EOF') &&
        pdfBuf.toString('latin1').includes(invNum),
      pdfBuf.length
    );

    const unknownPdf = await api('/invoices/E7-NOPE-' + nowSuffix() + '/pdf');
    check(
      'E7 GET /invoices/<unknown>/pdf → 404 INVOICE_NOT_FOUND',
      unknownPdf.status === 404 && unknownPdf.json?.code === 'INVOICE_NOT_FOUND',
      unknownPdf.json
    );

    const badFmt = await api('/invoices/' + encodeURIComponent(invNum) + '/pdf?format=bad');
    check(
      'E7 GET /invoices/<number>/pdf?format=bad → 400 VALIDATION_ERROR',
      badFmt.status === 400 && badFmt.json?.code === 'VALIDATION_ERROR',
      badFmt.json
    );
  }
  }});

  sections.push({ name: '34', deps: [], run: async () => {
  // 34. Sales report CSV/PDF export (E13: FR-RPT-002)
  console.log('\n=== 34. Sales report CSV/PDF export (E13: FR-RPT-002) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const expSku = 'E13-EXP-' + nowSuffix();
    const expProd = await api(
      '/products',
      'POST',
      {
        name: 'E13 Export Kameez',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: expSku, pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const expVariant = expProd.json?.variants?.[0]?.id ?? '';
    const expCo = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Export Buyer', phone: '03009991111', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: expVariant, qty: 1 }]
      })
    });
    const expCoJson = await expCo.json();
    const expOrderNo = expCoJson?.order?.number ?? '';
    check('E13 checkout produced an order number', expCo.status === 201 && !!expOrderNo, [expCo.status, expOrderNo]);

    const fetchHdrs = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': USER };
    const csvRes = await fetch(BASE + '/reports/sales?format=csv', { headers: fetchHdrs });
    const csvText = await csvRes.text();
    check(
      'E13 GET /reports/sales?format=csv → 200 text/csv, attachment, header row + known order',
      csvRes.status === 200 &&
        (csvRes.headers.get('content-type') ?? '').startsWith('text/csv') &&
        (csvRes.headers.get('content-disposition') ?? '').includes('attachment') &&
        csvText.startsWith('number,source,status,total_paisa,paid_paisa,created_at') &&
        csvText.includes(expOrderNo),
      [csvRes.status, csvRes.headers.get('content-type'), csvRes.headers.get('content-disposition')]
    );

    const pdfRes = await fetch(BASE + '/reports/sales?format=pdf', { headers: fetchHdrs });
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    check(
      'E13 GET /reports/sales?format=pdf → 200 %PDF- + %%EOF + attachment disposition',
      pdfRes.status === 200 &&
        (pdfRes.headers.get('content-type') ?? '').startsWith('application/pdf') &&
        (pdfRes.headers.get('content-disposition') ?? '').includes('attachment') &&
        pdfBuf.subarray(0, 5).toString('latin1') === '%PDF-' &&
        pdfBuf.toString('latin1').trimEnd().endsWith('%%EOF'),
      [pdfRes.status, pdfRes.headers.get('content-type'), pdfRes.headers.get('content-disposition')]
    );

    const badFmt = await api('/reports/sales?format=xml', 'GET', undefined, demHeaders);
    check(
      'E13 GET /reports/sales?format=xml → 400 VALIDATION_ERROR',
      badFmt.status === 400 && badFmt.json?.code === 'VALIDATION_ERROR',
      badFmt.json
    );

    const badDate = await api('/reports/sales?from=bad', 'GET', undefined, demHeaders);
    check(
      'E13 GET /reports/sales?from=bad → 400 INVALID_DATE_RANGE',
      badDate.status === 400 && badDate.json?.code === 'INVALID_DATE_RANGE',
      badDate.json
    );
  }
  }});

  sections.push({ name: '35', deps: [], run: async () => {
  // 35. Payment statements (E9: FR-RPT-003)
  console.log('\n=== 35. Payment statements (E9: FR-RPT-003) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    // Deliver a fresh COD order inside the current PKT window so the
    // statements row set contains a known delivered order.
    const stSku = 'E9-STMT-' + nowSuffix();
    const stProd = await api(
      '/products',
      'POST',
      {
        name: 'E9 Statement Kameez',
        taxClass: 'zero',
        status: 'active',
        variants: [{ sku: stSku, pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const stVariant = stProd.json?.variants?.[0]?.id ?? '';
    const stCo = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Statement Buyer', phone: '03009992222', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: stVariant, qty: 1 }]
      })
    });
    const stCoJson = await stCo.json();
    const stOrderNo = stCoJson?.order?.number ?? '';
    const stOrderId = stCoJson?.order?.id ?? '';
    check('E9 checkout produced an order number', stCo.status === 201 && !!stOrderNo, [stCo.status, stOrderNo]);
    await api('/orders/' + stOrderId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    await api('/orders/' + stOrderId + '/status', 'POST', { to: 'processing' }, demHeaders);
    await api(
      '/orders/' + stOrderId + '/fulfill',
      'POST',
      { courier: 'tcs', tracking_no: 'E9-TRK-' + nowSuffix() },
      demHeaders
    );
    await api('/orders/' + stOrderId + '/cod-delivered', 'POST', { cod_amount_paisa: 100000 }, demHeaders);

    const stmt = await api('/reports/statements', 'GET', undefined, demHeaders);
    const row = Array.isArray(stmt.json) ? stmt.json.find((r: any) => r.order_number === stOrderNo) : undefined;
    check(
      'E9 GET /reports/statements → 200 array with delivered order row (shape; commission value not asserted)',
      stmt.status === 200 &&
        Array.isArray(stmt.json) &&
        !!row &&
        typeof row.order_number === 'string' &&
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(row.date)) &&
        typeof row.source === 'string' &&
        typeof row.payment_method === 'string' &&
        typeof row.gross_paisa === 'number' &&
        typeof row.refunds_paisa === 'number' &&
        typeof row.commission_paisa === 'number' &&
        typeof row.net_paisa === 'number',
      row ?? stmt.json
    );

    const stFetchHdrs = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': USER };
    const stCsvRes = await fetch(BASE + '/reports/statements?format=csv', { headers: stFetchHdrs });
    const stCsvText = await stCsvRes.text();
    check(
      'E9 GET /reports/statements?format=csv → 200 text/csv, attachment, header line + known order',
      stCsvRes.status === 200 &&
        (stCsvRes.headers.get('content-type') ?? '').startsWith('text/csv') &&
        (stCsvRes.headers.get('content-disposition') ?? '').includes('attachment') &&
        stCsvText.startsWith(
          'order_number,date,source,payment_method,gross_paisa,refunds_paisa,commission_paisa,net_paisa'
        ) &&
        stCsvText.includes(stOrderNo),
      [stCsvRes.status, stCsvRes.headers.get('content-type'), stCsvRes.headers.get('content-disposition')]
    );

    const stPdfRes = await fetch(BASE + '/reports/statements?format=pdf', { headers: stFetchHdrs });
    const stPdfBuf = Buffer.from(await stPdfRes.arrayBuffer());
    check(
      'E9 GET /reports/statements?format=pdf → 200 %PDF- + %%EOF + attachment disposition',
      stPdfRes.status === 200 &&
        (stPdfRes.headers.get('content-type') ?? '').startsWith('application/pdf') &&
        (stPdfRes.headers.get('content-disposition') ?? '').includes('attachment') &&
        stPdfBuf.subarray(0, 5).toString('latin1') === '%PDF-' &&
        stPdfBuf.toString('latin1').trimEnd().endsWith('%%EOF'),
      [stPdfRes.status, stPdfRes.headers.get('content-type'), stPdfRes.headers.get('content-disposition')]
    );

    const stBad = await api('/reports/statements?from=bad', 'GET', undefined, demHeaders);
    check(
      'E9 GET /reports/statements?from=bad → 400 INVALID_DATE_RANGE',
      stBad.status === 400 && stBad.json?.code === 'INVALID_DATE_RANGE',
      stBad.json
    );
  }
  }});

  sections.push({ name: '36', deps: [], run: async () => {
  console.log('\n=== 36. Platform settings & user management (E14) ===');
  {
    const adminH = adminHeaders();
    const e2eOwnerId = '66666666-6666-4666-8666-666666666666';
    const e2eOwnerPhone = '03011119999';
    const platformAdminId = '00000000-0000-4000-8000-000000000009';

    const list0 = await api('/admin/platform/settings', 'GET', undefined, adminH);
    check('E14 GET /admin/platform/settings → 200 array (may be empty)', list0.status === 200 && Array.isArray(list0.json), list0.status);

    // Seed a real e2e owner user + role_assignment so the users endpoint has
    // a tenant-linked row to find (superuser connection, idempotent).
    await pg(
      `INSERT INTO users (id, phone, name, status)
       VALUES ($1, $2, 'E2E Owner', 'active')
       ON CONFLICT (phone) DO UPDATE SET status = 'active'`,
      [e2eOwnerId, e2eOwnerPhone]
    );
    await pg(
      `INSERT INTO role_assignments (user_id, tenant_id, role, invite_status)
       VALUES ($1, $2, 'owner', 'active')
       ON CONFLICT (user_id, tenant_id) DO NOTHING`,
      [e2eOwnerId, TENANT]
    );

    // AUD-C1-016: sms.gateway_url is RESERVED — PATCH must reject it with
    // SETTING_RESERVED instead of silently storing a value nothing consumes.
    const rawValue = 'https://sms.example.com/key-4242';
    const patch = await api('/admin/platform/settings', 'PATCH', { key: 'sms.gateway_url', value: rawValue }, adminH);
    check(
      'E14 PATCH reserved platform setting → 400 SETTING_RESERVED',
      patch.status === 400 && patch.json?.code === 'SETTING_RESERVED',
      patch.json
    );

    const list1 = await api('/admin/platform/settings', 'GET', undefined, adminH);
    const entry = Array.isArray(list1.json) ? list1.json.find((s: any) => s.key === 'sms.gateway_url') : undefined;
    const bodyText = JSON.stringify(list1.json);
    check(
      'E14 GET settings after rejected PATCH → reserved flag set and raw value masked',
      !!entry && entry.reserved === true && !bodyText.includes(rawValue),
      entry
    );

    // Keep the positive PATCH path covered with a writable setting (all
    // setting values travel as strings — the DTO rejects non-strings).
    const okPatch = await api('/admin/platform/settings', 'PATCH', { key: 'audit.retention_days', value: '731' }, adminH);
    check(
      'E14 PATCH writable platform setting → 200 set: true',
      okPatch.status === 200 &&
        okPatch.json?.key === 'audit.retention_days' &&
        okPatch.json?.set === true,
      okPatch.json
    );
    await api('/admin/platform/settings', 'PATCH', { key: 'audit.retention_days', value: '730' }, adminH);

    const badPatch = await api('/admin/platform/settings', 'PATCH', { key: 'Bad Key!', value: 'x' }, adminH);
    check(
      'E14 PATCH platform setting bad key → 400 VALIDATION_ERROR',
      badPatch.status === 400 && badPatch.json?.code === 'VALIDATION_ERROR',
      badPatch.json
    );

    const users = await api('/admin/users?search=' + e2eOwnerPhone, 'GET', undefined, adminH);
    const found = users.json?.data?.find((u: any) => u.phone === e2eOwnerPhone);
    check(
      'E14 GET /admin/users search finds e2e owner with tenants entry',
      users.status === 200 &&
        !!found &&
        Array.isArray(found.tenants) &&
        found.tenants.length > 0 &&
        found.tenants[0].tenantName &&
        found.tenants[0].role === 'owner' &&
        found.password_hash === undefined &&
        found.totp_secret === undefined,
      [users.status, found]
    );

    const block = await api('/admin/users/' + e2eOwnerId + '/status', 'POST', { status: 'blocked' }, adminH);
    check(
      'E14 POST user status blocked → status changes to blocked',
      (block.status === 200 || block.status === 201) && block.json?.status === 'blocked',
      [block.status, block.json]
    );

    // Authenticate with the seeded platform admin's own UUID so the
    // CANNOT_BLOCK_SELF guard (ctx.userId === :userId) can be exercised.
    const selfH = {
      'X-Dev-User-Id': platformAdminId,
      'X-Dev-Role': 'admin',
      'X-Dev-Tenant-Id': TENANT
    };
    const selfBlock = await api('/admin/users/' + platformAdminId + '/status', 'POST', { status: 'blocked' }, selfH);
    check(
      'E14 blocking self → 400 CANNOT_BLOCK_SELF',
      selfBlock.status === 400 && selfBlock.json?.code === 'CANNOT_BLOCK_SELF',
      [selfBlock.status, selfBlock.json]
    );
  }
  }});

  sections.push({ name: '37', deps: [], run: async () => {
  console.log('\n=== 37. Shop onboarding checklist (E3) ===');
  {
    // Same dev headers the rest of the suite uses for the demo tenant.
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-User-Id': 'owner-1' };
    const STEP_KEYS = ['profile', 'tax', 'zones', 'catalog'];

    const before = await api('/shop/onboarding', 'GET', undefined, demHeaders);
    const beforeKeys = before.json?.steps?.map((s: any) => s.key) ?? [];
    check(
      'E3 GET /shop/onboarding → 200, complete boolean, four steps in stable order',
      before.status === 200 &&
        typeof before.json?.complete === 'boolean' &&
        JSON.stringify(beforeKeys) === JSON.stringify(STEP_KEYS) &&
        Array.isArray(before.json?.steps) &&
        before.json.steps.every((s: any) => typeof s.done === 'boolean'),
      before.json
    );

    // The demo tenant's seeded data guarantees an active shipping zone and
    // at least one product, so those steps must read as done.
    const beforeZones = before.json?.steps?.find((s: any) => s.key === 'zones');
    const beforeCatalog = before.json?.steps?.find((s: any) => s.key === 'catalog');
    check(
      'E3 seeded demo shop has zones + catalog steps done',
      beforeZones?.done === true && beforeCatalog?.done === true,
      [beforeZones, beforeCatalog]
    );

    // profile flip: set city AND phone, then re-read the checklist.
    const patch = await api(
      '/shop/settings',
      'PATCH',
      { city: 'E2E-City-' + nowSuffix(), phone: '03011112222' },
      demHeaders
    );
    check('E3 PATCH /shop/settings city+phone → 200', patch.status === 200, patch.status);

    const after = await api('/shop/onboarding', 'GET', undefined, demHeaders);
    const profile = after.json?.steps?.find((s: any) => s.key === 'profile');
    check(
      'E3 profile step flips to done after city+phone set',
      after.status === 200 && profile?.done === true,
      after.json
    );

    // tax flip (dash-06): tax_classes round-trip through PATCH /shop/settings
    // and drive the checklist's tax step. The original value is captured and
    // restored at the end so the block stays idempotent across runs.
    const origSettings = await api('/shop/settings', 'GET', undefined, demHeaders);
    const origTax = Array.isArray(origSettings.json?.tax_classes) ? origSettings.json.tax_classes : [];

    const taxEmpty = await api('/shop/settings', 'PATCH', { tax_classes: [] }, demHeaders);
    check('E3 PATCH /shop/settings tax_classes [] → 200', taxEmpty.status === 200, taxEmpty.status);
    const afterEmpty = await api('/shop/onboarding', 'GET', undefined, demHeaders);
    const taxUndone = afterEmpty.json?.steps?.find((s: any) => s.key === 'tax');
    check(
      'E3 tax step flips to undone with empty tax_classes',
      afterEmpty.status === 200 && taxUndone?.done === false,
      afterEmpty.json
    );

    const taxSet = await api(
      '/shop/settings',
      'PATCH',
      { tax_classes: [{ code: 'e2e-tax', rate_bps: 500 }] },
      demHeaders
    );
    check('E3 PATCH /shop/settings tax_classes entry → 200', taxSet.status === 200, taxSet.status);
    const afterTax = await api('/shop/onboarding', 'GET', undefined, demHeaders);
    const taxDone = afterTax.json?.steps?.find((s: any) => s.key === 'tax');
    check(
      'E3 tax step flips to done after tax_classes set',
      afterTax.status === 200 && taxDone?.done === true,
      afterTax.json
    );

    // Server-side validation is the client's backstop (the dash-06 card mirrors it).
    const badTax = await api(
      '/shop/settings',
      'PATCH',
      { tax_classes: [{ code: 'x', rate_bps: 10001 }] },
      demHeaders
    );
    check(
      'E3 PATCH /shop/settings rate 10001 → 400 INVALID_TAX_CLASSES',
      badTax.status === 400 && badTax.json?.code === 'INVALID_TAX_CLASSES',
      [badTax.status, badTax.json]
    );

    // cs-01: staff-facing POS tax classes endpoint reflects the tenant config
    // set above (same rows PosService.checkout uses for recorded totals).
    const taxClasses = await api('/pos/tax-classes', 'GET', undefined, demHeaders);
    check(
      'cs-01 GET /pos/tax-classes returns the configured e2e-tax rate',
      taxClasses.status === 200 &&
        Array.isArray(taxClasses.json?.tax_classes) &&
        taxClasses.json.tax_classes.some(
          (c: any) => c?.code === 'e2e-tax' && c?.rate_bps === 500
        ),
      [taxClasses.status, taxClasses.json]
    );

    const restoreTax = await api('/shop/settings', 'PATCH', { tax_classes: origTax }, demHeaders);
    check('E3 restore original tax_classes → 200', restoreTax.status === 200, restoreTax.status);
  }
  }});

  sections.push({ name: '38', deps: [], run: async () => {
  console.log('\n=== 38. Disputes & moderation queue (E14: CM-076/CM-077) ===');
  {
    const adminH = adminHeaders();

    // A delivered order in the e2e tenant, then a dispute raised with the
    // order's customer phone (same identity pattern as tracking/returns).
    const dispSku = 'E14-DSP-' + nowSuffix();
    const dispProd = await api('/products', 'POST', {
      name: 'E14 Dispute Item',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: dispSku, pricePaisa: 120000, stock: 3 }]
    });
    const dispVariant = dispProd.json?.variants?.[0]?.id ?? '';
    const dispPhone = '03007771111';
    const dispCheckout = await api('/s/' + TENANT_SLUG + '/checkout', 'POST', {
      customer: { name: 'E14 Buyer', phone: dispPhone, address: 'Lahore' },
      payment: 'cod',
      items: [{ variantId: dispVariant, qty: 1 }]
    });
    const dispOrder = dispCheckout.json?.order ?? {};
    await api('/orders/' + dispOrder.id + '/status', 'POST', { to: 'confirmed' });
    await api('/orders/' + dispOrder.id + '/status', 'POST', { to: 'processing' });
    await api('/orders/' + dispOrder.id + '/fulfill', 'POST', {
      courier: 'tcs',
      tracking_no: 'E14-TRK-' + nowSuffix()
    });
    await api('/orders/' + dispOrder.id + '/cod-delivered', 'POST', {
      cod_amount_paisa: dispOrder.totalPaisa
    });

    const raise = await api('/storefront/disputes', 'POST', {
      order_number: dispOrder.number,
      reason: 'Item not as described',
      phone: dispPhone,
      // Order numbers are per-tenant sequences; the slug disambiguates
      // across parallel shard namespaces (the storefront always sends it).
      slug: TENANT_SLUG
    });
    check(
      'E14 POST /storefront/disputes → 201 open dispute bound to the order',
      raise.status === 201 &&
        raise.json?.status === 'open' &&
        raise.json?.order_number === dispOrder.number &&
        typeof raise.json?.id === 'string',
      [raise.status, raise.json]
    );

    const dupRaise = await api('/storefront/disputes', 'POST', {
      order_number: dispOrder.number,
      reason: 'Raising again',
      phone: dispPhone,
      slug: TENANT_SLUG
    });
    check(
      'E14 duplicate dispute → 409 DISPUTE_EXISTS',
      dupRaise.status === 409 && dupRaise.json?.code === 'DISPUTE_EXISTS',
      [dupRaise.status, dupRaise.json]
    );

    const list = await api('/admin/reports?kind=dispute', 'GET', undefined, adminH);
    const row = Array.isArray(list.json?.data)
      ? list.json.data.find((r: any) => r.targetId === dispOrder.number)
      : undefined;
    check(
      'E14 GET /admin/reports?kind=dispute → 200 row with tenantName',
      list.status === 200 &&
        !!row &&
        row.kind === 'dispute' &&
        row.status === 'open' &&
        row.tenantName === 'E2E Test Shop',
      [list.status, row]
    );

    // adm-16 case detail: report row + reporter + full order target + history.
    const detail = await api('/admin/reports/' + row.id, 'GET', undefined, adminH);
    check(
      'adm-16 GET /admin/reports/:id → order case detail (items/payments/timeline/shop)',
      detail.status === 200 &&
        detail.json?.target?.order?.number === dispOrder.number &&
        detail.json?.target?.order?.items?.length === 1 &&
        Array.isArray(detail.json?.target?.order?.payments) &&
        Array.isArray(detail.json?.target?.order?.timeline) &&
        detail.json?.target?.order?.shop?.name === 'E2E Test Shop',
      [detail.status, detail.json]
    );

    // adm-16 refund remedy on the delivered COD order (Rs 500.00 of the paid total).
    const refund = await api('/admin/reports/' + row.id + '/remedy', 'POST',
      { action: 'refund', amount_paisa: 50000, note: 'E2E dispute refund' }, adminH);
    check(
      'adm-16 POST /admin/reports/:id/remedy refund → outcome refunded',
      (refund.status === 200 || refund.status === 201) &&
        refund.json?.outcome === 'refunded' && refund.json?.remedyPaisa === 50000,
      [refund.status, refund.json]
    );
    const detailAfter = await api('/admin/reports/' + row.id, 'GET', undefined, adminH);
    check(
      'adm-16 refund recorded on the order (paidPaisa, credit note, payment refund entry, case history)',
      detailAfter.status === 200 &&
        detailAfter.json?.status === 'resolved' && detailAfter.json?.outcome === 'refunded' &&
        detailAfter.json?.target?.order?.paidPaisa === dispOrder.totalPaisa - 50000 &&
        detailAfter.json?.target?.order?.creditNotes?.length === 1 &&
        detailAfter.json?.target?.order?.payments?.[0]?.refunds?.length === 1 &&
        Array.isArray(detailAfter.json?.history),
      [detailAfter.status, detailAfter.json]
    );

    // adm-16 rule in favour of a party (existing resolve endpoint + ruling).
    const raise2 = await api('/storefront/disputes', 'POST', {
      order_number: dispOrder.number, reason: 'Ruling check', phone: dispPhone, slug: TENANT_SLUG
    });
    const list2 = await api('/admin/reports?kind=dispute&status=open', 'GET', undefined, adminH);
    const ruleRow = list2.json?.data?.find((r: any) => r.targetId === dispOrder.number && r.reason === 'Ruling check');
    const rule = await api('/admin/reports/' + ruleRow.id + '/resolve', 'POST',
      { action: 'resolve', ruling: 'ruled_buyer', resolution: 'Ruled in favour of the buyer' }, adminH);
    check(
      'adm-16 rule in favour → outcome ruled_buyer',
      (rule.status === 200 || rule.status === 201) &&
        rule.json?.outcome === 'ruled_buyer' && rule.json?.status === 'resolved',
      [rule.status, rule.json]
    );

    // adm-17 (retargeted at the ruling resolve): dispute resolution notifies
    // the shop in_app and does not double-fire on a 409 retry.
    const dispNotifs = await pgRows<{ channel: string; template: string }>(
      "SELECT channel, template FROM notifications WHERE tenant_id = $1 AND template = 'dispute_resolved'",
      [TENANT]
    );
    check(
      'adm-17 dispute resolution notifies the shop (in_app) and does not double-fire on 409',
      dispNotifs.some((r) => r.template === 'dispute_resolved' && r.channel === 'in_app'),
      dispNotifs
    );
    const dispCountBefore = await pgRows<{ n: string }>(
      "SELECT count(*)::text AS n FROM notifications WHERE tenant_id = $1 AND template = 'dispute_resolved'",
      [TENANT]
    );
    const resolveAgain2 = await api('/admin/reports/' + ruleRow.id + '/resolve', 'POST', { action: 'dismiss' }, adminH);
    const dispCountAfter = await pgRows<{ n: string }>(
      "SELECT count(*)::text AS n FROM notifications WHERE tenant_id = $1 AND template = 'dispute_resolved'",
      [TENANT]
    );
    check(
      'adm-17 ALREADY_RESOLVED does not double-notify',
      resolveAgain2.status === 409 && Number(dispCountAfter[0]?.n ?? 0) === Number(dispCountBefore[0]?.n ?? 0),
      [resolveAgain2.status, dispCountBefore, dispCountAfter]
    );

    // adm-16 cancel remedy on a fresh pending order (restores its stock).
    const cancelCheckout = await api('/s/' + TENANT_SLUG + '/checkout', 'POST', {
      customer: { name: 'E14 Buyer', phone: dispPhone, address: 'Lahore' },
      payment: 'cod', items: [{ variantId: dispVariant, qty: 1 }]
    });
    const cancelOrder = cancelCheckout.json?.order ?? {};
    const raise3 = await api('/storefront/disputes', 'POST', {
      order_number: cancelOrder.number, reason: 'Cancel my order', phone: dispPhone, slug: TENANT_SLUG
    });
    const list3 = await api('/admin/reports?kind=dispute&status=open', 'GET', undefined, adminH);
    const cancelRow = list3.json?.data?.find((r: any) => r.targetId === cancelOrder.number);
    const cancel = await api('/admin/reports/' + cancelRow.id + '/remedy', 'POST',
      { action: 'cancel', note: 'E2E dispute cancel' }, adminH);
    check('adm-16 cancel remedy → outcome cancelled',
      (cancel.status === 200 || cancel.status === 201) && cancel.json?.outcome === 'cancelled',
      [cancel.status, cancel.json]);
    const cancelDetail = await api('/admin/reports/' + cancelRow.id, 'GET', undefined, adminH);
    check('adm-16 cancel transitions the order',
      cancelDetail.json?.target?.order?.status === 'cancelled', [cancelDetail.status, cancelDetail.json]);
    const stockAfter = await api('/products?search=' + dispSku);
    check('adm-16 cancelled order restored stock (2 = 3 - 1 delivered - 1 + 1 restored)',
      stockAfter.json?.data?.[0]?.variants?.[0]?.stock === 2, [stockAfter.status, stockAfter.json]);

    // adm-16 bulk resolve: one open dispute + the already-resolved ruling row.
    const raise4 = await api('/storefront/disputes', 'POST', {
      order_number: dispOrder.number, reason: 'Bulk check', phone: dispPhone, slug: TENANT_SLUG
    });
    const list4 = await api('/admin/reports?kind=dispute&status=open', 'GET', undefined, adminH);
    const bulkRow = list4.json?.data?.find((r: any) => r.targetId === dispOrder.number && r.reason === 'Bulk check');
    const bulk = await api('/admin/reports/bulk', 'POST',
      { ids: [bulkRow.id, ruleRow.id], action: 'resolve', resolution: 'Bulk resolved' }, adminH);
    const bulkOk = bulk.json?.results?.find((r: any) => r.id === bulkRow.id);
    const bulkSkipped = bulk.json?.results?.find((r: any) => r.id === ruleRow.id);
    check('adm-16 bulk resolve → per-row results (ok + ALREADY_RESOLVED)',
      (bulk.status === 200 || bulk.status === 201) &&
        bulk.json?.results?.length === 2 && bulkOk?.ok === true &&
        bulkSkipped?.ok === false && bulkSkipped?.code === 'ALREADY_RESOLVED',
      [bulk.status, bulk.json]);

    // Existing double-resolve guard still holds (refund already resolved row).
    const resolveAgain = await api('/admin/reports/' + row.id + '/resolve', 'POST', { action: 'dismiss' }, adminH);
    check('E14 second resolve → 409 ALREADY_RESOLVED',
      resolveAgain.status === 409 && resolveAgain.json?.code === 'ALREADY_RESOLVED',
      [resolveAgain.status, resolveAgain.json]);

    // DB-017: concurrent duplicate submits race the SELECT-then-INSERT dedupe;
    // the unique index (047_reports_dispute_dedupe) must let exactly one win.
    const raceCheckout = await api('/s/' + TENANT_SLUG + '/checkout', 'POST', {
      customer: { name: 'E14 Race Buyer', phone: dispPhone, address: 'Lahore' },
      payment: 'cod',
      items: [{ variantId: dispVariant, qty: 1 }]
    });
    const raceNumber = raceCheckout.json?.order?.number ?? '';
    const races = await Promise.all(
      Array.from({ length: 5 }, () =>
        api('/storefront/disputes', 'POST', {
          order_number: raceNumber,
          reason: 'Concurrent duplicate submit',
          phone: dispPhone,
          slug: TENANT_SLUG
        })
      )
    );
    const created = races.filter((r) => r.status === 201).length;
    const conflicted = races.filter((r) => r.status === 409 && r.json?.code === 'DISPUTE_EXISTS').length;
    check(
      'E14 concurrent duplicate disputes → exactly one 201 and four 409 DISPUTE_EXISTS',
      raceNumber.length > 0 && created === 1 && conflicted === 4,
      [races.map((r) => [r.status, r.json?.code])]
    );

    // adm-16 moderation: remove archives the reported product.
    const modSku = 'E14-MOD-' + nowSuffix();
    const modProd = await api('/products', 'POST', {
      name: 'E14 Moderation Item', taxClass: 'zero', status: 'active',
      variants: [{ sku: modSku, pricePaisa: 10000, stock: 1 }]
    });
    const repProd = await api('/storefront/reports', 'POST', {
      target_type: 'product', target_id: modProd.json?.id ?? '', reason: 'Misleading product'
    });
    const modList = await api('/admin/reports?kind=content&status=open', 'GET', undefined, adminH);
    const modRow = modList.json?.data?.find((r: any) => r.targetId === (modProd.json?.id ?? ''));
    const remove = await api('/admin/reports/' + modRow.id + '/moderate', 'POST',
      { action: 'remove', note: 'E2E removal' }, adminH);
    check('adm-16 moderate remove → outcome removed',
      (remove.status === 200 || remove.status === 201) && remove.json?.outcome === 'remove',
      [remove.status, remove.json]);
    const modDetail = await api('/admin/reports/' + modRow.id, 'GET', undefined, adminH);
    check('adm-16 removed product archived',
      modDetail.json?.target?.product?.status === 'archived', [modDetail.status, modDetail.json]);

    // adm-16 moderation: approve dismisses without touching the shop.
    const repShop = await api('/storefront/reports', 'POST', {
      target_type: 'shop', target_id: TENANT_SLUG, reason: 'Misleading listing'
    });
    const shopList = await api('/admin/reports?kind=content&status=open', 'GET', undefined, adminH);
    const shopRow = shopList.json?.data?.find((r: any) => r.id === repShop.json?.id);
    const approve = await api('/admin/reports/' + shopRow.id + '/moderate', 'POST',
      { action: 'approve', note: 'Looks fine' }, adminH);
    check('adm-16 moderate approve → outcome approved, status dismissed',
      (approve.status === 200 || approve.status === 201) && approve.json?.outcome === 'approved',
      [approve.status, approve.json]);

    // adm-16 moderation: ban suspends a throwaway shop and blocks its owner.
    const banSlug = 'e2e-ban-' + nowSuffix();
    const banPhone = '0300555' + String(2000 + Math.floor(Math.random() * 7999));
    // APIDB-019: shop_register OTP for the ban-target owner phone.
    const banOtpReq = await fetch(BASE + '/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: banPhone, purpose: 'shop_register' })
    });
    const banOtpJson = await banOtpReq.json();
    const regBan = await fetch(BASE + '/shops/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: banSlug, name: 'E2E Ban Target', owner_phone: banPhone,
        code: String(banOtpJson?.devCode ?? '')
      })
    });
    const regBanJson = await regBan.json();
    await api('/admin/shops/' + regBanJson.tenant_id + '/approve', 'POST', undefined, adminH);
    const repBan = await api('/storefront/reports', 'POST', {
      target_type: 'shop', target_id: banSlug, reason: 'Fraudulent shop'
    });
    const banList = await api('/admin/reports?kind=content&status=open', 'GET', undefined, adminH);
    const banRow = banList.json?.data?.find((r: any) => r.id === repBan.json?.id);
    const ban = await api('/admin/reports/' + banRow.id + '/moderate', 'POST',
      { action: 'ban', note: 'E2E ban' }, adminH);
    check('adm-16 moderate ban → outcome banned + owner blocked',
      (ban.status === 200 || ban.status === 201) &&
        ban.json?.outcome === 'ban' && typeof ban.json?.blockedOwner === 'string',
      [ban.status, ban.json]);
    const bannedShop = await api('/admin/shops', 'GET', undefined, adminH);
    check('adm-16 banned shop suspended',
      bannedShop.json?.data?.find((s: any) => s.slug === banSlug)?.status === 'suspended',
      [bannedShop.status, bannedShop.json]);

    // adm-16 moderation guard: disputes cannot be moderated.
    // Rerun-safe: dismiss any open disputes a previous crashed run left on
    // this order before raising a fresh one (dedupe is order+reporter).
    const preList = await api('/admin/reports?kind=dispute&status=open', 'GET', undefined, adminH);
    const preRows = (Array.isArray(preList.json?.data) ? preList.json.data : []).filter(
      (r: any) => r.targetId === dispOrder.number
    );
    if (preRows.length > 0) {
      await api('/admin/reports/bulk', 'POST',
        { ids: preRows.map((r: any) => r.id), action: 'dismiss', resolution: 'pre-run cleanup' }, adminH);
    }
    const raise5 = await api('/storefront/disputes', 'POST', {
      order_number: dispOrder.number, reason: 'Moderation guard', phone: dispPhone, slug: TENANT_SLUG
    });
    const list5 = await api('/admin/reports?kind=dispute&status=open', 'GET', undefined, adminH);
    const guardRow = list5.json?.data?.find((r: any) => r.targetId === dispOrder.number && r.reason === 'Moderation guard');
    const modOnDispute = await api('/admin/reports/' + guardRow.id + '/moderate', 'POST',
      { action: 'remove' }, adminH);
    check('adm-16 moderate on a dispute → 409 NOT_CONTENT_REPORT',
      modOnDispute.status === 409 && modOnDispute.json?.code === 'NOT_CONTENT_REPORT',
      [modOnDispute.status, modOnDispute.json]);

    // Existing unknown-slug content report guard (unchanged).
    const repUnknown = await api('/storefront/reports', 'POST', {
      target_type: 'shop', target_id: 'no-such-shop-' + nowSuffix(), reason: 'Not real'
    });
    check('E14 POST /storefront/reports → 201 real slug, 404 TARGET_NOT_FOUND unknown slug',
      repShop.status === 201 && repShop.json?.status === 'open' && typeof repShop.json?.id === 'string' &&
      repUnknown.status === 404 && repUnknown.json?.code === 'TARGET_NOT_FOUND',
      [repShop.status, repShop.json, repUnknown.status, repUnknown.json]);
  }
  }});

  sections.push({ name: '38b', deps: [], run: async () => {
  console.log('\n=== 38b. Admin decision notifications (adm-17) ===');
  {
    const adm = adminHeaders();
    const freshTenantId = randomUUID();
    const ownerPhone = '03019990001';
    const ownerId = '77777777-7777-4777-8777-777777777777';
    const slug = 'notify-' + freshTenantId.slice(0, 8);
    await pg(
      `INSERT INTO users (id, phone, name, status) VALUES ($1, $2, 'Notify Owner', 'active')
       ON CONFLICT (phone) DO UPDATE SET status = 'active'`,
      [ownerId, ownerPhone]
    );
    await pg(
      `INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Notify Test Shop', 'pending')`,
      [freshTenantId, slug]
    );
    await pg(
      `INSERT INTO role_assignments (user_id, tenant_id, role, invite_status) VALUES ($1, $2, 'owner', 'active')`,
      [ownerId, freshTenantId]
    );

    const approve = await api('/admin/shops/' + freshTenantId + '/approve', 'POST', undefined, adm);
    check('adm-17 approve → 201 approved', approve.status === 201 && approve.json?.status === 'approved', approve.json);
    const approveRows = await pgRows<{ channel: string; recipient: string }>(
      "SELECT channel, recipient FROM notifications WHERE tenant_id = $1 AND template = 'shop_approved'",
      [freshTenantId]
    );
    check(
      'adm-17 approve sends in_app + SMS to owner phone',
      approveRows.some((r) => r.channel === 'in_app') && approveRows.some((r) => r.channel === 'sms' && r.recipient === ownerPhone),
      approveRows
    );

    const susp = await api('/admin/shops/' + freshTenantId + '/suspend', 'POST', { reason: 'E2E suspend reason' }, adm);
    check('adm-17 suspend → 201 suspended', susp.status === 201 && susp.json?.status === 'suspended', susp.json);
    const suspRows = await pgRows<{ channel: string; recipient: string; payload: { reason?: string } }>(
      "SELECT channel, recipient, payload FROM notifications WHERE tenant_id = $1 AND template = 'shop_suspended'",
      [freshTenantId]
    );
    check(
      'adm-17 suspend sends in_app + SMS with the reason',
      suspRows.some((r) => r.channel === 'in_app' && r.payload?.reason === 'E2E suspend reason') &&
        suspRows.some((r) => r.channel === 'sms' && r.recipient === ownerPhone),
      suspRows
    );

    const rea = await api('/admin/shops/' + freshTenantId + '/reactivate', 'POST', undefined, adm);
    check('adm-17 reactivate → 201 approved', rea.status === 201 && rea.json?.status === 'approved', rea.json);
    const reaRows = await pgRows<{ channel: string }>(
      "SELECT channel FROM notifications WHERE tenant_id = $1 AND template = 'shop_reactivated'",
      [freshTenantId]
    );
    check('adm-17 reactivate sends both channels', reaRows.some((r) => r.channel === 'in_app') && reaRows.some((r) => r.channel === 'sms'), reaRows);

    const rejectId = randomUUID();
    await pg(
      `INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Rejected Test Shop', 'pending')`,
      [rejectId, 'reject-' + rejectId.slice(0, 8)]
    );
    await pg(
      `INSERT INTO role_assignments (user_id, tenant_id, role, invite_status) VALUES ($1, $2, 'owner', 'active')`,
      [ownerId, rejectId]
    );
    const rej = await api('/admin/shops/' + rejectId + '/reject', 'POST', undefined, adm);
    check('adm-17 reject → 201 suspended', rej.status === 201 && rej.json?.status === 'suspended', rej.json);
    const rejRows = await pgRows<{ channel: string; payload: { reason?: string } }>(
      "SELECT channel, payload FROM notifications WHERE tenant_id = $1 AND template = 'shop_rejected'",
      [rejectId]
    );
    check(
      'adm-17 reject sends in_app + SMS with onboarding reason',
      rejRows.some((r) => r.channel === 'in_app' && r.payload?.reason === 'Rejected during onboarding review') &&
        rejRows.some((r) => r.channel === 'sms'),
      rejRows
    );

    const plans = await api('/plans');
    const proId = (plans.json ?? []).find((p: { name: string }) => p.name === 'Pro')?.id ?? '';
    const sub = await api('/admin/shops/' + freshTenantId + '/subscribe', 'POST', { plan_id: proId, cycle: 'monthly' }, adm);
    check('adm-17 admin subscribe → 201', sub.status === 201 && !!sub.json?.planName, [sub.status, sub.json?.planName]);
    const subRows = await pgRows<{ channel: string; payload: { plan?: string } }>(
      "SELECT channel, payload FROM notifications WHERE tenant_id = $1 AND template = 'subscription_activated'",
      [freshTenantId]
    );
    check('adm-17 plan change sends subscription_activated in_app', subRows.some((r) => r.channel === 'in_app' && r.payload?.plan === 'Pro'), subRows);

    // Review fix: fixed report ids + ON CONFLICT DO NOTHING keep reruns idempotent.
    // The reporter id is FIXED too — a per-run randomUUID breaks the reports FK
    // on reruns (the phone conflict keeps the old user row).
    const reporterId = '77777777-7777-4777-8777-777777777778';
    const reporterPhone = '03019990002';
    const orderNo = 'E2E-DISP-' + freshTenantId.slice(0, 6);
    // Fixed ids survive reruns on dev DBs — reset to 'open' before each run.
    await pg(
      `DELETE FROM reports WHERE id IN ('88888888-8888-4888-8888-888888888881', '88888888-8888-4888-8888-888888888882')`
    );
    // Clear any old-run reporter row holding the phone BEFORE the fixed insert
    // (a stale random-id row would violate users_phone_key otherwise).
    await pg(
      `DELETE FROM users WHERE phone = $1 AND id <> $2`,
      [reporterPhone, reporterId]
    );
    await pg(
      `INSERT INTO users (id, phone, name, status) VALUES ($1, $2, 'Dispute Reporter', 'active')
       ON CONFLICT (id) DO UPDATE SET phone = EXCLUDED.phone, status = 'active'`,
      [reporterId, reporterPhone]
    );
    await pg(
      `INSERT INTO reports (id, tenant_id, reporter_user_id, kind, target_type, target_id, reason)
       VALUES ($1, $2, $3, 'dispute', 'order', $4, 'wrong item delivered')
       ON CONFLICT (id) DO NOTHING`,
      ['88888888-8888-4888-8888-888888888881', freshTenantId, reporterId, orderNo]
    );
    const resolved = await api('/admin/reports/88888888-8888-4888-8888-888888888881/resolve', 'POST', { action: 'resolve', resolution: 'Refund issued' }, adm);
    check('adm-17 dispute resolve → 201 resolved', (resolved.status === 200 || resolved.status === 201) && resolved.json?.status === 'resolved', resolved.json);
    const dispRows = await pgRows<{ channel: string; recipient: string; payload: { target?: string; resolution?: string } }>(
      "SELECT channel, recipient, payload FROM notifications WHERE tenant_id = $1 AND template = 'dispute_resolved'",
      [freshTenantId]
    );
    check(
      'adm-17 dispute resolve sends shop in_app + reporter SMS',
      dispRows.some((r) => r.channel === 'in_app' && r.payload?.target === orderNo && r.payload?.resolution === 'Refund issued') &&
        dispRows.some((r) => r.channel === 'sms' && r.recipient === reporterPhone),
      dispRows
    );
    const dupRes = await api('/admin/reports/88888888-8888-4888-8888-888888888881/resolve', 'POST', { action: 'resolve' }, adm);
    check('adm-17 duplicate resolve → 409', dupRes.status === 409 && dupRes.json?.code === 'ALREADY_RESOLVED', dupRes.json);
    const dupCount = await pgRows<{ n: string }>(
      "SELECT count(*)::text AS n FROM notifications WHERE tenant_id = $1 AND template = 'dispute_resolved'",
      [freshTenantId]
    );
    check('adm-17 duplicate resolve does not double-notify', Number(dupCount[0]?.n ?? 0) === 2, dupCount);

    await pg(
      `INSERT INTO reports (id, tenant_id, reporter_user_id, kind, target_type, target_id, reason)
       VALUES ($1, $2, $3, 'dispute', 'order', $4, 'late delivery')
       ON CONFLICT (id) DO NOTHING`,
      ['88888888-8888-4888-8888-888888888882', freshTenantId, reporterId, orderNo + '-2']
    );
    const dismissed = await api('/admin/reports/88888888-8888-4888-8888-888888888882/resolve', 'POST', { action: 'dismiss', resolution: 'Outside return window' }, adm);
    check('adm-17 dispute dismiss → 201 dismissed', (dismissed.status === 200 || dismissed.status === 201) && dismissed.json?.status === 'dismissed', dismissed.json);
    const dismRows = await pgRows<{ channel: string }>(
      "SELECT channel FROM notifications WHERE tenant_id = $1 AND template = 'dispute_dismissed'",
      [freshTenantId]
    );
    check('adm-17 dispute dismiss sends both channels', dismRows.some((r) => r.channel === 'in_app') && dismRows.some((r) => r.channel === 'sms'), dismRows);
  }
  }});

  sections.push({ name: '38c', deps: [], run: async () => {
  console.log('\n=== 38c. Notification sort index + retention (PERF-016) ===');
  {
    // pgRows uses SUPER_URL ?? DATABASE_URL: as superuser RLS is bypassed, but
    // with only the app role the fail-closed notifications policy requires
    // the session GUC — set it transaction-locally on the shared connection
    // regardless so both modes behave identically.
    const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await client.connect();
    try {
      await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', TENANT]);
      const idx = await client.query(
        `SELECT i.indexname, x.indisvalid
           FROM pg_indexes i
           JOIN pg_class c ON c.relname = i.indexname
           JOIN pg_index x ON x.indexrelid = c.oid
          WHERE i.indexname = 'notifications_tenant_sort_idx'`
      );
      check(
        'PERF-016: notifications_tenant_sort_idx exists and is valid',
        idx.rows.length === 1 && idx.rows[0].indisvalid === true,
        idx.rows
      );
      const recipient = 'seed-' + nowSuffix();
      await client.query(
        `INSERT INTO notifications (tenant_id, channel, template, recipient, payload, status, sent_at, read_at, created_at)
         VALUES ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now() - interval '100 days', now() - interval '100 days', now() - interval '100 days'),
                ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now() - interval '400 days', NULL, now() - interval '400 days'),
                ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now(), NULL, now())`,
        [TENANT, recipient]
      );
      const pruned = await client.query('SELECT prune_notifications() AS n');
      check(
        'PERF-016: prune_notifications deletes read>=90d and any>=365d rows (>= 2)',
        Number(pruned.rows[0].n) >= 2,
        pruned.rows
      );
      const remaining = await client.query(
        'SELECT count(*)::int AS n FROM notifications WHERE recipient = $1',
        [recipient]
      );
      check('PERF-016: recent row survives the retention pass', Number(remaining.rows[0].n) === 1, remaining.rows);
    } finally {
      await client.end();
    }
    const notifs = await api('/notifications?limit=50');
    const ats = Array.isArray(notifs.json)
      ? notifs.json.map((n: { at?: string }) => new Date(n.at ?? 0).getTime())
      : [];
    check(
      'PERF-016: GET /notifications?limit=50 returns at values non-increasing (new index preserves ordering)',
      notifs.status === 200 && ats.every((t: number, i: number) => i === 0 || t <= ats[i - 1]),
      [notifs.status, ats.length]
    );
  }
  }});

  sections.push({ name: '39', deps: [], run: async () => {
  console.log('\n=== 39. Dunning lifecycle (E1) ===');
  {
    const adminH = adminHeaders();
    // pg() is fire-and-forget; this local helper returns rows for read-backs.
    const pgRead = async (sql: string, params: unknown[] = []): Promise<{ status?: string }[]> => {
      const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
      await client.connect();
      try {
        return (await client.query<{ status?: string }>(sql, params)).rows;
      } finally {
        await client.end();
      }
    };
    // Namespaced scratch IDs: section 39 runs in TWO shards (assigned + as a
    // dependency of 39b/40), and 39b's admin cancel would otherwise race the
    // other shard's dunning assertions on the same fixed rows.
    const scratchTenant = '99999999-9999-4999-8999-' + (NS_SUFFIX || '999999999999');
    const scratchPlan = '10000000-0000-4000-8000-000000000004'; // Pro (seeded)
    const subId = '88888888-8888-4888-8888-' + (NS_SUFFIX || '888888888888');
    // Seed a scratch tenant + overdue trial subscription (idempotent).
    await pg(
      `INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Dunning Scratch', 'approved')
       ON CONFLICT (id) DO NOTHING`,
      [scratchTenant, 'dunning-scratch' + TENANT_NS]
    );
    await pg(
      `INSERT INTO subscriptions (id, tenant_id, plan_id, cycle, status, current_period_end)
       VALUES ($1, $2, $3, 'monthly', 'trial', now() - interval '1 day')
       ON CONFLICT (id) DO UPDATE SET status = 'trial', current_period_end = now() - interval '1 day'`,
      [subId, scratchTenant, scratchPlan]
    );

    const run1 = await api('/admin/billing/run-dunning', 'POST', undefined, adminH);
    const subAfter1 = await pgRead(`SELECT status::text AS status FROM subscriptions WHERE id = $1`, [subId]);
    check(
      'E1 run-dunning: overdue trial → dunning',
      // The response COUNTS are global (run-dunning scans every tenant's
      // overdue subscriptions), so parallel shards race on them — the row
      // transition is the binding assertion.
      run1.status === 201 &&
        Array.isArray(subAfter1) && subAfter1.some((r: any) => r?.status === 'dunning'),
      [run1.status, run1.json, subAfter1]
    );

    await pg(
      `UPDATE subscriptions SET status = 'dunning', current_period_end = now() - interval '4 days' WHERE id = $1`,
      [subId]
    );
    const run2 = await api('/admin/billing/run-dunning', 'POST', undefined, adminH);
    const subAfter2 = await pgRead(`SELECT status::text AS status FROM subscriptions WHERE id = $1`, [subId]);
    check(
      'E1 run-dunning: dunning overdue 3+ days → suspended',
      // Row transition only — the response count is global and races across
      // parallel shards (see run1 note).
      run2.status === 201 &&
        Array.isArray(subAfter2) && subAfter2.some((r: any) => r?.status === 'suspended'),
      [run2.status, run2.json, subAfter2]
    );
  }
  }});

  sections.push({ name: '39b', deps: ["39"], run: async () => {
  console.log('\n=== 39b. Admin console subscription cancel (adm-08) ===');
  {
    // adm-08: determinism note — this section assumes the dunning scheduler
    // is disabled (DUNNING_SCHEDULER_ENABLED unset), which CI and the local
    // verification battery guarantee; a locally enabled scheduler could race
    // the section-39 seed window.
    const adminH = adminHeaders();
    // Namespaced to match section 39 (see the note there).
    const scratchTenant = '99999999-9999-4999-8999-' + (NS_SUFFIX || '999999999999');
    const subId = '88888888-8888-4888-8888-' + (NS_SUFFIX || '888888888888');
    // Section 39 left the scratch subscription suspended; re-seed it active
    // (section 39 re-seeds on every run, so order stays deterministic).
    await pg(
      `UPDATE subscriptions SET status = 'active', current_period_end = now() + interval '30 days',
              cancel_reason = NULL, cancelled_at = NULL WHERE id = $1`,
      [subId]
    );

    const cancel1 = await api(
      '/admin/shops/' + scratchTenant + '/subscription/cancel',
      'POST',
      { reason: 'Admin console test' },
      adminH
    );
    check(
      'adm-08 admin cancel → 201 cancelled with reason persisted',
      cancel1.status === 201 &&
        cancel1.json?.status === 'cancelled' &&
        cancel1.json?.cancelReason === 'Admin console test',
      [cancel1.status, cancel1.json]
    );

    const cancel2 = await api(
      '/admin/shops/' + scratchTenant + '/subscription/cancel',
      'POST',
      { reason: 'again' },
      adminH
    );
    check(
      'adm-08 second cancel → 409 ALREADY_CANCELLED',
      cancel2.status === 409 && cancel2.json?.code === 'ALREADY_CANCELLED',
      [cancel2.status, cancel2.json]
    );

    // NOTE: 66666666-… is the BILLING_TENANT seeded in section 6, so the
    // unknown-shop check uses a UUID that is never seeded.
    const cancelUnknown = await api(
      '/admin/shops/' + '77777777-7777-4777-8777-777777777777' + '/subscription/cancel',
      'POST',
      { reason: 'x' },
      adminH
    );
    check(
      'adm-08 cancel unknown shop → 404 SHOP_NOT_FOUND',
      cancelUnknown.status === 404 && cancelUnknown.json?.code === 'SHOP_NOT_FOUND',
      [cancelUnknown.status, cancelUnknown.json]
    );

    const ownerCancel = await api(
      '/admin/shops/' + scratchTenant + '/subscription/cancel',
      'POST',
      { reason: 'x' },
      { 'X-Dev-Tenant-Id': scratchTenant, 'X-Dev-User-Id': 'owner-1' }
    );
    check(
      'adm-08 cancel as tenant owner → 403 ADMIN_REQUIRED',
      ownerCancel.status === 403 && ownerCancel.json?.code === 'ADMIN_REQUIRED',
      [ownerCancel.status, ownerCancel.json]
    );
  }
  }});

  sections.push({ name: '40', deps: ["39"], run: async () => {
  console.log('\n=== 40. Audit log CSV export (E14 CM-079) ===');
  {
    const adminH = adminHeaders();
    // Hygiene: the export enforces REPORT_MAX_EXPORT_ROWS (default 20000) and
    // long-lived dev databases accumulate audit rows across every run. Keep
    // only the newest 18000 rows so the CSV contract check stays meaningful
    // (a fresh CI database never crosses the cap, so this is a no-op there).
    await pg(
      `DELETE FROM audit_log WHERE id IN (
         SELECT id FROM audit_log ORDER BY created_at DESC, id DESC OFFSET 18000
       )`
    );
    const csvRes = await fetch(BASE + '/admin/audit-log?format=csv', { headers: adminH });
    const csvBody = await csvRes.text();
    check(
      'E14 GET /admin/audit-log?format=csv → 200 text/csv with header + a known action',
      csvRes.status === 200 &&
        (csvRes.headers.get('content-type') ?? '').startsWith('text/csv') &&
        csvBody.split(/\r?\n/)[0] === 'at,actor,tenant_id,action,resource,reason' &&
        csvBody.includes('admin.billing.dunning_run') &&
        /(^|\r?\n)TOTAL,\d+\r?\n?$/.test(csvBody),
      [csvRes.status, csvRes.headers.get('content-type'), csvBody.slice(0, 120)]
    );
    const badFmt = await api('/admin/audit-log?format=xml', 'GET', undefined, adminH);
    check(
      'E14 audit-log bad format → 400 VALIDATION_ERROR',
      badFmt.status === 400 && badFmt.json?.code === 'VALIDATION_ERROR',
      [badFmt.status, badFmt.json]
    );
  }
  }});

  sections.push({ name: '41', deps: ["29"], run: async () => {
  console.log('\n=== 41. COD reconciliation report (E8) ===');
  {
    const codH = { 'X-Dev-Tenant-Id': TENANT, 'X-Dev-User-Id': USER };
    const cod = await api('/reports/cod', 'GET', undefined, codH);
    check(
      'E8 GET /reports/cod → 200 with totals and delivered COD rows',
      cod.status === 200 &&
        !!cod.json?.totals &&
        typeof cod.json.totals.orders === 'number' &&
        cod.json.totals.orders >= 1 &&
        Array.isArray(cod.json.data) &&
        cod.json.data.every((r: any) => r.status === 'collected' || r.status === 'outstanding'),
      [cod.status, cod.json?.totals, cod.json?.data?.length]
    );
    const codCsvRes = await fetch(BASE + '/reports/cod?format=csv', { headers: codH });
    const codCsvBody = await codCsvRes.text();
    check(
      'E8 GET /reports/cod?format=csv → header + totals row',
      codCsvRes.status === 200 &&
        codCsvBody.split(/\r?\n/)[0] === 'order_number,source,date,total_paisa,collected_paisa,refunds_paisa,outstanding_paisa,status' &&
        codCsvBody.includes('TOTALS'),
      [codCsvRes.status, codCsvBody.slice(0, 120)]
    );
    const codBad = await api('/reports/cod?format=xml', 'GET', undefined, codH);
    check(
      'E8 /reports/cod bad format → 400 VALIDATION_ERROR',
      codBad.status === 400 && codBad.json?.code === 'VALIDATION_ERROR',
      [codBad.status, codBad.json]
    );
  }
  }});

  sections.push({ name: '42', deps: [], run: async () => {
  console.log('\n=== 42. ARCH-001: suspended shop must not fall back to the dev fixture ===');
  {
    await pg('UPDATE tenants SET status = $1 WHERE id = $2', ['suspended', DEMO]);
    let archShop: Response;
    let archProducts: Response;
    let archCheckout: Response;
    try {
      archShop = await fetch(BASE + '/s/demo-shop');
      archProducts = await fetch(BASE + '/s/demo-shop/products');
      archCheckout = await fetch(BASE + '/s/demo-shop/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: { name: 'T', phone: '03009994444', address: 'Lahore' },
          payment: 'cod',
          items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }]
        })
      });
    } finally {
      // Restore even if a fetch throws so the suite stays re-runnable
      // (section 10 asserts the shop directory lists demo-shop).
      await pg('UPDATE tenants SET status = $1 WHERE id = $2', ['approved', DEMO]);
    }
    check(
      'ARCH-001: GET /s/demo-shop on suspended tenant → 404 (no fixture fallback)',
      archShop!.status === 404,
      archShop!.status
    );
    check(
      'ARCH-001: GET /s/demo-shop/products on suspended tenant → 404',
      archProducts!.status === 404,
      archProducts!.status
    );
    check(
      'ARCH-001: POST /s/demo-shop/checkout on suspended tenant → 404 before any write',
      archCheckout!.status === 404,
      archCheckout!.status
    );
  }
  }});

  sections.push({ name: '43', deps: [], run: async () => {
  console.log('\n=== 43. DB-003: outbox give-up reaches terminal failed after 8 failures ===');
  {
    // Drives claim/retry SQL directly: the live worker's exponential backoff
    // would take ~20 minutes for 8 attempts. Everything runs inside ONE
    // transaction that is rolled back, so the live worker never sees the
    // uncommitted rows, and its FOR UPDATE SKIP LOCKED claim skips any other
    // row this transaction briefly locks.
    const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await client.connect();
    const captured: Record<string, unknown> = {};
    // NOTE: outbox_claim_batch claims EVERY claimable row in the table, so
    // each scenario runs in its OWN rolled-back transaction containing only
    // its own event — otherwise one loop's claim sweeps the other's row into
    // 'processing' before its mark_retry ever runs.
    const runScenario = async (kind: string, markFailedOn8: boolean) => {
      const ev = uuid();
      await client.query('BEGIN');
      try {
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, kind, payload, status, attempts, next_attempt_at, created_at, updated_at)
           VALUES ($1, $2, $3, '{"test":true}'::jsonb, 'pending', 0, now(), now() - interval '1 day', now())`,
          [ev, TENANT, kind]
        );
        const attemptsSeen: number[] = [];
        for (let i = 0; i < 8; i++) {
          const claimed = await client.query(
            'SELECT id, attempts FROM outbox_claim_batch(25) WHERE id = $1',
            [ev]
          );
          const row = claimed.rows[0];
          attemptsSeen.push(row ? Number(row.attempts) : -1);
          if (row) {
            if (i < 7) {
              await client.query('SELECT outbox_mark_retry($1, $2, $3)', [ev, 0, 'db003 failure ' + i]);
            } else if (markFailedOn8) {
              await client.query('SELECT outbox_mark_failed($1, $2)', [ev, 'db003 final failure']);
            } else {
              await client.query('SELECT outbox_mark_retry($1, $2, $3)', [ev, 0, 'db003 failure ' + i]);
            }
          }
        }
        const after = await client.query(
          'SELECT status, attempts, last_error FROM outbox_events WHERE id = $1',
          [ev]
        );
        const reclaim = await client.query(
          'SELECT id FROM outbox_claim_batch(25) WHERE id = $1',
          [ev]
        );
        return { attemptsSeen, after: after.rows[0] ?? null, reclaimCount: reclaim.rowCount };
      } finally {
        await client.query('ROLLBACK');
      }
    };

    const scnA = await runScenario('notification', true);
    const scnB = await runScenario('webhook', false);
    await client.end();
    captured.attemptsSeen = scnA.attemptsSeen;
    captured.aAfter = scnA.after;
    captured.aReclaimCount = scnA.reclaimCount;
    captured.bAfter = scnB.after;

    check(
      'DB-003: one event is claimed exactly 8 times at attempts 0..7',
      JSON.stringify(captured.attemptsSeen) === JSON.stringify([0, 1, 2, 3, 4, 5, 6, 7]),
      captured.attemptsSeen
    );
    const aAfterRec = captured.aAfter as { status?: string; attempts?: number; last_error?: string } | null;
    check(
      'DB-003: worker give-up marks the event failed with attempts = 8 and last_error set',
      aAfterRec?.status === 'failed' && Number(aAfterRec.attempts) === 8 && typeof aAfterRec.last_error === 'string',
      captured.aAfter
    );
    check(
      'DB-003: a terminal-failed event is never claimable again',
      captured.aReclaimCount === 0,
      captured.aReclaimCount
    );
    const bAfterRec = captured.bAfter as { status?: string; attempts?: number; last_error?: string } | null;
    check(
      'DB-003: mark_retry itself flips to failed at the cap (no stranded pending row)',
      bAfterRec?.status === 'failed' && Number(bAfterRec.attempts) === 8 && typeof bAfterRec.last_error === 'string',
      captured.bAfter
    );
  }
  }});

  sections.push({ name: '43b', deps: ["43"], run: async () => {
  console.log('\n=== 43b. DB-019: retention pruners + indexes ===');
  {
    // Runs AFTER the DB-003 section so it cannot prune terminal rows later
    // tests rely on. Earlier live sections leave their own terminal outbox
    // rows, so counts assert by sentinel IDs and n >= expected — never an
    // exact total (review fix).
    const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await client.connect();
    try {
      // outbox_events and notifications are RLS fail-closed: as superuser RLS
      // is bypassed, but with only the app role the session GUC is required —
      // set it transaction-locally on the shared connection regardless.
      await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', TENANT]);
      const sentinels = [uuid(), uuid(), uuid(), uuid(), uuid()]; // done-8d, done-1d, failed-91d, failed-1d, pending-30d
      const ins = (id: string, status: string, updatedDaysAgo: number) =>
        client.query(
          `INSERT INTO outbox_events (id, tenant_id, kind, payload, status, attempts, next_attempt_at, created_at, updated_at)
           VALUES ($1, $2, 'notification', '{"test":true}'::jsonb, $3, 0, now(), now() - interval '10 days', now() - ($4 || ' days')::interval)`,
          [id, TENANT, status, String(updatedDaysAgo)]
        );
      await ins(sentinels[0], 'done', 8);
      await ins(sentinels[1], 'done', 1);
      await ins(sentinels[2], 'failed', 91);
      await ins(sentinels[3], 'failed', 1);
      await ins(sentinels[4], 'pending', 30);
      const first = await client.query('SELECT prune_outbox_events() AS n');
      check('P4-RET01: prune removes the two old terminal sentinels (n >= 2)', Number(first.rows[0].n) >= 2, first.rows);
      const second = await client.query("SELECT prune_outbox_events('0 seconds','0 seconds') AS n");
      check('P4-RET02: zero-window prune removes the remaining terminal sentinels (n >= 2)', Number(second.rows[0].n) >= 2, second.rows);
      const remaining = await client.query(
        'SELECT count(*)::int AS n FROM outbox_events WHERE id = ANY($1::uuid[])',
        [[sentinels[0], sentinels[1], sentinels[2], sentinels[3]]]
      );
      check('P4-RET03: all terminal sentinels pruned', Number(remaining.rows[0].n) === 0, remaining.rows);
      const pendingLeft = await client.query('SELECT count(*)::int AS n FROM outbox_events WHERE id = $1', [sentinels[4]]);
      check('P4-RET04: pending sentinel survives pruning', Number(pendingLeft.rows[0].n) === 1, pendingLeft.rows);
      const indexes = await pgRows<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE indexname IN ('outbox_events_created_at_idx','outbox_events_terminal_prune_idx','audit_log_created_at_idx','notifications_read_prune_idx')"
      );
      check('P4-RET05: DB-019 retention indexes exist', indexes.length === 4, indexes);

      const nRecipient = 'ret-' + nowSuffix();
      await client.query(
        `INSERT INTO notifications (tenant_id, channel, template, recipient, payload, status, sent_at, read_at, created_at)
         VALUES ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now() - interval '13 months', now() - interval '13 months', now() - interval '13 months'),
                ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now() - interval '13 months', NULL, now() - interval '13 months'),
                ($1, 'sms', 'order_placed', $2, '{}'::jsonb, 'sent', now() - interval '1 month', now() - interval '1 month', now() - interval '1 month')`,
        [TENANT, nRecipient]
      );
      const nPruned = await client.query("SELECT prune_read_notifications('12 months') AS n");
      check('P4-RET06: only the 13-month-old READ notification is pruned', Number(nPruned.rows[0].n) === 1, nPruned.rows);

      await client.query(
        `INSERT INTO audit_log (actor, tenant_id, action, resource, created_at)
         VALUES (NULL, $1, 'e2e.retention', 'maintenance/retention', now() - interval '3 years'),
                (NULL, $1, 'e2e.retention', 'maintenance/retention', now())`,
        [TENANT]
      );
      const aPruned = await client.query("SELECT prune_audit_log('2 years') AS n");
      check('P4-RET07: only the 3-year-old audit row is pruned', Number(aPruned.rows[0].n) === 1, aPruned.rows);
      await client.query("DELETE FROM audit_log WHERE action = 'e2e.retention'");
    } finally {
      await client.end();
    }
  }
  }});

  sections.push({ name: '44', deps: [], run: async () => {
  console.log('\n=== 44. DB-004: concurrent customer upsert is atomic ===');
  {
    // upsertByPhone create race: two concurrent POS customer attaches for the
    // same brand-new phone used to find-then-save and 23505 -> 409 on one.
    const racePhone = '0300' + String(10000000 + Math.floor(Math.random() * 89999999));
    const c1 = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    const c2 = await api('/pos/carts', 'POST', { device_id: 'e2e-device' + TENANT_NS });
    const [a1, a2] = await Promise.all([
      api('/pos/carts/' + c1.json?.id + '/customer', 'POST', { phone: racePhone }),
      api('/pos/carts/' + c2.json?.id + '/customer', 'POST', { phone: racePhone })
    ]);
    check(
      'DB-004: concurrent first-time customer attaches both succeed',
      a1.status < 300 && a2.status < 300,
      [a1.status, a2.status]
    );
    const raceRows = await pgRows<{ n: number }>(
      `WITH ctx AS (SELECT set_config('app.tenant_id', $2::text, true))
       SELECT count(*)::int AS n FROM customers, ctx
        WHERE tenant_id = $1 AND phone = $3`,
      [TENANT, TENANT, racePhone]
    );
    check('DB-004: exactly one customer row after the race', raceRows[0]?.n === 1, raceRows[0]?.n);
    const a3 = await api('/pos/carts/' + c1.json?.id + '/customer', 'POST', { phone: racePhone });
    const raceRows2 = await pgRows<{ n: number }>(
      `WITH ctx AS (SELECT set_config('app.tenant_id', $2::text, true))
       SELECT count(*)::int AS n FROM customers, ctx
        WHERE tenant_id = $1 AND phone = $3`,
      [TENANT, TENANT, racePhone]
    );
    check(
      'DB-004: sequential re-attach keeps one row (ON CONFLICT DO UPDATE path)',
      a3.status < 300 && raceRows2[0]?.n === 1,
      [a3.status, raceRows2[0]?.n]
    );

    // updateAddresses create race: OTP in before ever ordering (no customer
    // row yet), then two concurrent address-book PATCHes used to race the
    // same create path (customerOtpVerify never creates a row).
    const addrRacePhone = '0300' + String(10000000 + Math.floor(Math.random() * 89999999));
    // Retry loop: the shared demo-shop can be mid-suspend (section 42 in a
    // parallel shard suspends/restores the shared DEMO tenant briefly), which
    // makes the OTP request fail without a dev_code.
    let verifyR: { status: number; json: any } = { status: 0, json: {} };
    for (let otpAttempt = 0; otpAttempt < 3; otpAttempt += 1) {
      const otpR = await api('/storefront/otp/request', 'POST', { slug: 'demo-shop', phone: addrRacePhone });
      verifyR = await api('/storefront/otp/verify', 'POST', {
        slug: 'demo-shop',
        phone: addrRacePhone,
        code: otpR.json?.dev_code
      });
      if (verifyR.status === 201 && verifyR.json?.access_token) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    check('DB-004: fresh customer OTP verify', verifyR.status === 201 && !!verifyR.json?.access_token, verifyR.status);
    const authH = { Authorization: 'Bearer ' + verifyR.json?.access_token };
    // Retry pair: the shared demo-shop's brief suspend window (section 42 in
    // a parallel shard) can reject customer-token requests mid-window; the
    // create-race under test is unaffected by one bounded retry.
    let p1: { status: number; json: any } = { status: 0, json: {} };
    let p2: { status: number; json: any } = { status: 0, json: {} };
    for (let patchAttempt = 0; patchAttempt < 3; patchAttempt += 1) {
      [p1, p2] = await Promise.all([
        api('/storefront/me/addresses', 'PATCH', { addresses: ['Race Home'] }, authH),
        api('/storefront/me/addresses', 'PATCH', { addresses: ['Race Office'] }, authH)
      ]);
      if (p1.status === 200 && p2.status === 200) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    check(
      'DB-004: concurrent address-book PATCHes both succeed',
      p1.status === 200 && p2.status === 200,
      [p1.status, p2.status]
    );
    const addrRaceRows = await pgRows<{ n: number; addresses: string[] }>(
      `WITH ctx AS (SELECT set_config('app.tenant_id', $2::text, true))
       SELECT count(*)::int AS n, (array_agg(addresses))[1] AS addresses
         FROM customers, ctx
        WHERE tenant_id = $1 AND phone = $3`,
      [DEMO, DEMO, addrRacePhone]
    );
    check(
      'DB-004: one row only; address book holds one of the two concurrent lists',
      addrRaceRows[0]?.n === 1 &&
        Array.isArray(addrRaceRows[0]?.addresses) &&
        addrRaceRows[0]!.addresses.length === 1 &&
        (addrRaceRows[0]!.addresses[0] === 'Race Home' || addrRaceRows[0]!.addresses[0] === 'Race Office'),
      [addrRaceRows[0]?.n, addrRaceRows[0]?.addresses]
    );
  }
  }});

  sections.push({ name: '28b', deps: [], run: async () => {
  console.log('\n28. Customer Lifecycle (cus-01 — create/update/archive/detail/email/city)');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const cusPhone = '0300' + String(20000000 + Math.floor(Math.random() * 89999999));

    // create (owner) — 201 with email/city echoed
    const created = await api('/customers', 'POST', { phone: cusPhone, name: 'E2E Cus-01', email: 'cus01@example.com', city: 'Lahore' }, demHeaders);
    check('cus-01: POST /customers returns 201 with id/email/city', created.status === 201 && !!created.json?.id && created.json?.email === 'cus01@example.com' && created.json?.city === 'Lahore', [created.status, created.json]);
    // duplicate phone -> 409
    const dup = await api('/customers', 'POST', { phone: cusPhone }, demHeaders);
    check('cus-01: duplicate phone returns 409 CUSTOMER_EXISTS', dup.status === 409 && dup.json?.code === 'CUSTOMER_EXISTS', [dup.status, dup.json]);
    // staff cannot create
    const staffCreate = await api('/customers', 'POST', { phone: cusPhone + '1' }, { 'X-Dev-Tenant-Id': DEMO, 'X-Dev-Role': 'staff' });
    check('cus-01: staff POST /customers rejected 403 OWNER_REQUIRED', staffCreate.status === 403 && staffCreate.json?.code === 'OWNER_REQUIRED', [staffCreate.status, staffCreate.json]);
    // empty patch -> 400
    const emptyPatch = await api('/customers/' + created.json.id, 'PATCH', {}, demHeaders);
    check('cus-01: empty PATCH rejected 400 EMPTY_PATCH', emptyPatch.status === 400 && emptyPatch.json?.code === 'EMPTY_PATCH', [emptyPatch.status, emptyPatch.json]);
    // update city; null clears email
    const patched = await api('/customers/' + created.json.id, 'PATCH', { city: 'Karachi' }, demHeaders);
    const cleared = await api('/customers/' + created.json.id, 'PATCH', { email: null }, demHeaders);
    check('cus-01: PATCH updates city and null clears email', patched.status === 200 && patched.json?.city === 'Karachi' && cleared.status === 200 && (cleared.json?.email === null || cleared.json?.email === undefined), [patched.status, cleared.status, cleared.json]);
    // order + invoice for the customer (zero-tax variant, exact cash payment)
    const cusProd = await api('/products', 'POST', { name: 'E2E Cus-01 Prod', taxClass: 'zero', status: 'active', variants: [{ sku: 'E2E-CUS-' + nowSuffix(), pricePaisa: 50000, stock: 5 }] }, demHeaders);
    const cusVariant = cusProd.json?.variants?.[0]?.id ?? '';
    const cusCart = await api('/pos/carts', 'POST', { device_id: 'e2e-cus-cart' + TENANT_NS }, demHeaders);
    await api('/pos/carts/' + cusCart.json.id + '/items', 'POST', { variantId: cusVariant, qty: 1 }, demHeaders);
    await api('/pos/carts/' + cusCart.json.id + '/customer', 'POST', { phone: cusPhone }, demHeaders);
    const cusCheckout = await api('/pos/carts/' + cusCart.json.id + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: 50000 }] }, { ...demHeaders, 'Idempotency-Key': uuid() });
    check('cus-01: checkout for customer returns 201', cusCheckout.status === 201, cusCheckout.status);
    // detail enrichment (FR-CRM-002): orders + invoices present
    const detail = await api('/customers/' + created.json.id, 'GET', undefined, demHeaders);
    check('cus-01: GET detail includes order history and invoices', detail.status === 200 && Array.isArray(detail.json?.orders) && detail.json.orders.length >= 1 && Array.isArray(detail.json?.invoices) && detail.json.invoices.length >= 1, [detail.status, detail.json?.orders?.length, detail.json?.invoices?.length]);
    // archive -> hidden from default list, visible with archived=1, detail still 200
    const arch = await api('/customers/' + created.json.id, 'DELETE', undefined, demHeaders);
    const archAgain = await api('/customers/' + created.json.id, 'DELETE', undefined, demHeaders);
    const listDefault = await api('/customers?q=' + encodeURIComponent(cusPhone), 'GET', undefined, demHeaders);
    const listArchived = await api('/customers?q=' + encodeURIComponent(cusPhone) + '&archived=1', 'GET', undefined, demHeaders);
    const detailArchived = await api('/customers/' + created.json.id, 'GET', undefined, demHeaders);
    check('cus-01: DELETE archives (idempotent) and hides from default list', arch.status === 200 && arch.json?.archived === true && archAgain.status === 200 && listDefault.json?.meta?.total === 0 && listArchived.json?.meta?.total === 1 && detailArchived.status === 200 && !!detailArchived.json?.archivedAt, [arch.status, archAgain.status, listDefault.json, listArchived.json, detailArchived.status]);
    // new activity reactivates
    const cusCart2 = await api('/pos/carts', 'POST', { device_id: 'e2e-cus-cart2' + TENANT_NS }, demHeaders);
    await api('/pos/carts/' + cusCart2.json.id + '/customer', 'POST', { phone: cusPhone }, demHeaders);
    const listReact = await api('/customers?q=' + encodeURIComponent(cusPhone), 'GET', undefined, demHeaders);
    check('cus-01: POS attach reactivates archived customer', listReact.json?.meta?.total === 1, [listReact.status, listReact.json]);
  }
  }});

  sections.push({ name: '45', deps: ["3"], run: async () => {
  console.log('\n=== 45. Order detail + search + date filters (dash-10) ===');
  {
    const listRes = await api('/orders?page=1&page_size=5');
    const first = listRes.json?.data?.[0];
    if (!first) {
      check(
        'dash-10: GET /orders returned at least one order',
        false,
        JSON.stringify({ status: listRes.status, body: listRes.json })
      );
    } else {
      const detailRes = await api('/orders/' + first.id);
      const d = detailRes.json;
      check(
        'dash-10: GET /orders/:id returns customer, items, payments and timeline',
        detailRes.status === 200 &&
          typeof d?.customerSnapshot === 'object' &&
          Array.isArray(d?.items) &&
          Array.isArray(d?.payments) &&
          Array.isArray(d?.timeline) &&
          d?.timeline.length > 0,
        [detailRes.status, Array.isArray(d?.items), Array.isArray(d?.payments), Array.isArray(d?.timeline)]
      );

      const qRes = await api('/orders?q=' + encodeURIComponent(first.number));
      check(
        'dash-10: GET /orders?q= finds by order number',
        qRes.status === 200 &&
          Array.isArray(qRes.json?.data) &&
          qRes.json.data.some((o: { id: string }) => o.id === first.id),
        qRes.status
      );

      const phone = typeof d?.customerSnapshot?.phone === 'string' ? d.customerSnapshot.phone : '';
      if (phone) {
        const phoneRes = await api('/orders?q=' + encodeURIComponent(phone));
        check(
          'dash-10: GET /orders?q= finds by customer phone',
          phoneRes.status === 200 && Array.isArray(phoneRes.json?.data) && phoneRes.json.data.length > 0,
          phoneRes.status
        );
      }

      // dash-10 review fix: assert an INCLUSION outcome, not just a numeric
      // meta.total (a broken from-filter would otherwise pass vacuously).
      // Boundaries are UTC-anchored (controller + repositories), and orders
      // created during this run fall inside the full range.
      const wideRes = await api('/orders?from=2000-01-01&to=2099-12-31&page_size=100');
      check(
        'dash-10: full-range date filter keeps every order (inclusive bounds)',
        wideRes.status === 200 &&
          typeof wideRes.json?.meta?.total === 'number' &&
          wideRes.json.meta.total > 0 &&
          wideRes.json.meta.total === listRes.json?.meta?.total,
        [wideRes.status, wideRes.json?.meta?.total, listRes.json?.meta?.total]
      );

      const today = new Date().toISOString().slice(0, 10);
      const fromRes = await api('/orders?from=' + today + '&to=' + today);
      check(
        'dash-10: accepts valid from/to (UTC day window)',
        fromRes.status === 200 &&
          Array.isArray(fromRes.json?.data) &&
          typeof fromRes.json?.meta?.total === 'number',
        fromRes.status
      );

      const pastRes = await api('/orders?to=2000-01-01');
      check(
        'dash-10: date filter excludes everything before 2000',
        pastRes.status === 200 && pastRes.json?.meta?.total === 0,
        [pastRes.status, pastRes.json?.meta?.total]
      );

      const badDate = await api('/orders?from=not-a-date');
      check('dash-10: malformed from date is rejected 400', badDate.status === 400, badDate.status);

      const impossibleDate = await api('/orders?from=2026-02-31');
      check(
        'dash-10: impossible calendar date (Feb 31) is rejected 400',
        impossibleDate.status === 400,
        impossibleDate.status
      );

      const invertedRange = await api('/orders?from=2026-12-01&to=2026-01-01');
      check(
        'dash-10: from after to is rejected 400',
        invertedRange.status === 400,
        invertedRange.status
      );

      const badStatus = await api('/orders?status=bogus');
      check('APIDB-004: unknown order status is rejected 400', badStatus.status === 400, badStatus.status);

      const invRes = await api('/orders/' + first.id + '/invoice');
      check(
        'dash-10: GET /orders/:id/invoice returns the invoice (or clean 404)',
        invRes.status === 200 ? typeof invRes.json?.number === 'string' : invRes.status === 404,
        invRes.status
      );
    }
  }
  }});

  sections.push({ name: '46', deps: [], run: async () => {
  console.log('\n=== 46. SYS-TST-011: offline replay payload contract (committed fixture → live checkout) ===');
  {
    // SYS-TST-011 / SYS2-TST-006: the mobile offline queue replays a queued
    // sale via POST /pos/checkout with the exact JSON committed in
    // apps/mobile/test/golden/offline_checkout_replay_payload.json (the same
    // file the Dart golden test pins). POST that file to the live API after
    // seeding the two variants its items reference, so server-side DTO drift
    // (a field rename or type change in SingleCheckoutDto/AddItemDto) fails
    // THIS gate instead of silently shipping. The fixture's `var-1`/`var-2`
    // item placeholders are not UUIDs (variants.id is a uuid column and
    // AddItemDto.variantId is @IsUUID), so they cannot be inserted directly —
    // this check keeps the fixture's SHAPE authoritative and maps the two
    // placeholders onto two freshly seeded catalog variants, in order.
    const fixturePath = join(
      __dirname, '..', '..', '..',
      'apps', 'mobile', 'test', 'golden', 'offline_checkout_replay_payload.json'
    );
    let fixture: any;
    try {
      fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
    } catch (err) {
      check('SYS-TST-011: committed mobile replay fixture is readable at ' + fixturePath, false, String(err));
      return;
    }
    check('SYS-TST-011: fixture carries the SingleCheckoutDto surface (device_id/items/payments)',
      typeof fixture?.device_id === 'string' &&
        Array.isArray(fixture?.items) && fixture.items.length === 2 &&
        fixture.items.every((i: any) => typeof i?.variantId === 'string' && typeof i?.qty === 'number') &&
        Array.isArray(fixture?.payments) && fixture.payments.length === 1,
      fixture);

    // Seed the var-1/var-2 pair as real catalog variants priced 150000 paisa:
    // 2×150000 + 1×150000 = 450000 gross, so the fixture's 450000 cash tender
    // covers the 10%-discounted 405000 total (zero-rated tax, no elevation PIN).
    const replaySku1 = 'E2E-REPLAY-' + nowSuffix() + '-1';
    const replaySku2 = 'E2E-REPLAY-' + nowSuffix() + '-2';
    const prod1 = await api('/products', 'POST', {
      name: 'E2E Replay Variant 1', taxClass: 'zero', status: 'active',
      variants: [{ sku: replaySku1, pricePaisa: 150000, stock: 10 }]
    });
    const prod2 = await api('/products', 'POST', {
      name: 'E2E Replay Variant 2', taxClass: 'zero', status: 'active',
      variants: [{ sku: replaySku2, pricePaisa: 150000, stock: 10 }]
    });
    const v1 = prod1.json?.variants?.[0]?.id ?? '';
    const v2 = prod2.json?.variants?.[0]?.id ?? '';
    check('SYS-TST-011: seeded the two variants the fixture references',
      prod1.status === 201 && prod2.status === 201 && !!v1 && !!v2,
      [prod1.status, prod2.status, v1, v2]);

    // Rebind the two item placeholders onto the seeded UUIDs, keeping every
    // other byte of the committed fixture (field names and types) identical.
    const replayBody = {
      ...fixture,
      items: (fixture.items as any[]).map((item: any, idx: number) => ({ ...item, variantId: idx === 0 ? v1 : v2 }))
    };
    const co = await api('/pos/checkout', 'POST', replayBody, { 'Idempotency-Key': uuid() });
    check('SYS-TST-011: live API accepts the committed replay fixture (201 + receipt)',
      co.status === 201 &&
        typeof co.json?.order_number === 'string' &&
        typeof co.json?.total_paisa === 'number' &&
        typeof co.json?.order?.number === 'string',
      [co.status, co.json]);
    // 2×150000 + 1×150000 = 450000; 10% discount = 45000; zero tax => 405000.
    check('SYS-TST-011: fixture discount/customer/payments were honored end-to-end (total 405000)',
      co.json?.total_paisa === 405000 &&
        co.json?.order?.totalPaisa === 405000 &&
        co.json?.order?.discountPaisa === 45000,
      [co.json?.total_paisa, co.json?.order?.totalPaisa, co.json?.order?.discountPaisa]);
  }
  }});

  // ---- section selection: default runs all sections in registry order ----
  const shardRaw = process.env.E2E_SHARD;
  const shardCountRaw = process.env.E2E_SHARD_COUNT;
  const sectionsFilter = process.env.E2E_SECTIONS;
  const selected = new Set<string>();
  const byName = new Map<string, SectionDef>(sections.map((s) => [s.name, s]));
  function addSection(name: string): void {
    if (selected.has(name)) return;
    const sec = byName.get(name);
    if (!sec) {
      console.error('E2E_SECTIONS/E2E_SHARD references unknown section: ' + name);
      process.exit(2);
    }
    selected.add(name);
    for (const dep of sec.deps) addSection(dep);
  }
  if (shardRaw !== undefined || shardCountRaw !== undefined) {
    const shard = Number(shardRaw);
    const shardCount = Number(shardCountRaw);
    if (!Number.isInteger(shard) || !Number.isInteger(shardCount) || shardCount < 1 || shard < 0 || shard >= shardCount) {
      console.error('E2E_SHARD=i and E2E_SHARD_COUNT=n must both be set with integers 0 <= i < n');
      process.exit(2);
    }
    // Sections by index modulo; each shard also pulls in every section its
    // assigned sections depend on (order-dependent data flow), so each
    // shard process is self-sufficient under its own tenant namespace.
    sections.forEach((s, i) => {
      if (i % shardCount === shard) addSection(s.name);
    });
  } else if (sectionsFilter) {
    // Debug filter, e.g. E2E_SECTIONS=1-5,9 — runs the listed sections
    // plus their dependencies in registry order.
    for (const part of sectionsFilter.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const rangeMatch = t.match(/^(\d+)-(\d+)$/);
      if (rangeMatch) {
        const a = Number(rangeMatch[1]);
        const b = Number(rangeMatch[2]);
        for (let n = a; n <= b; n += 1) addSection(String(n));
      } else {
        addSection(t);
      }
    }
  } else {
    for (const s of sections) selected.add(s.name);
  }
  for (const s of sections) {
    if (!selected.has(s.name)) continue;
    await s.run();
  }

  console.log('\n========================================');
  console.log('RESULTS: ' + passed + ' passed, ' + failed + ' failed');
  if (failed > 0) process.exitCode = 1;
}
void main().catch((err) => {
  console.error('E2E crashed:', err);
  process.exitCode = 1;
});
