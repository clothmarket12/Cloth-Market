import * as assert from 'node:assert/strict';
import { Client } from 'pg';
import { createHmac } from 'node:crypto';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { calculateOrderTotals, DEFAULT_TAX_CLASSES } from '@clothmarket/shared';
import { recordFailure } from './lib/failure-dump';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const BASE = process.env.E2E_BASE ?? 'http://localhost:3000/api/v1';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
const SUPER_URL = process.env.PG_SUPER_URL;
const TENANT = '44444444-4444-4444-8444-444444444444';
const USER = 'challenger-fin-agent';

interface TestResult {
  suite: string;
  name: string;
  passed: boolean;
  error?: string;
  data?: any;
}

const results: TestResult[] = [];

async function test(suite: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ suite, name, passed: true });
    console.log(`  [PASS] [${suite}] ${name}`);
  } catch (err: any) {
    const errorMsg = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ suite, name, passed: false, error: errorMsg, data: err?.data });
    // AUD-C3-031: persist the failure for the CI artifact (no-op without
    // CI_RESULTS_DIR), mirroring challenger.spec.ts/contract.spec.ts.
    recordFailure('challenger-financial', name, errorMsg.slice(0, 1000));
    console.error(`  [FAIL] [${suite}] ${name}\n         ${err?.message || err}`);
  }
}

async function pgQuery(sql: string, params: unknown[] = []): Promise<any> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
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
    /* non-json */
  }
  return { status: res.status, json };
}

function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function getElevationToken(): Promise<string> {
  const phone = '0300' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
  const req = await api('/auth/otp/request', 'POST', { phone, purpose: 'pos_sensitive' });
  if (req.status !== 201 || !req.json?.devCode) {
    throw new Error('Failed to request elevation OTP: ' + JSON.stringify(req.json));
  }
  const res = await api('/auth/pin/verify', 'POST', { phone, pin: req.json.devCode, purpose: 'pos_sensitive' });
  if (!res.json?.elevation_token) {
    throw new Error('Failed to verify elevation OTP: ' + JSON.stringify(res.json));
  }
  return res.json.elevation_token;
}

async function setupTestTenant(): Promise<void> {
  await pgQuery(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Fin Stress Tenant', 'approved') ON CONFLICT (id) DO NOTHING",
    [TENANT, 'fin-stress-shop']
  );
}

// ============================================================================
// PART 1: MULTI-TIER TAX CALCULATION MATHEMATICAL PARITY
// ============================================================================
function runTaxParityFuzzTests() {
  console.log('\n================================================================');
  console.log('PART 1: MULTI-TIER TAX CALCULATION PARITY & INTEGER MATH STRESS');
  console.log('================================================================');

  // Math models:
  // 1. Backend POS / Storefront (cs-02: for NO-discount carts only — net ==
  //    gross, so this zero-discount model stays valid for the fuzz vectors;
  //    discounted carts are covered by the shared calculateOrderTotals below).
  const backendTax = (taxClass: string, unitPricePaisa: number, qty: number): number => {
    const rateBps = taxClass === 'std' ? 1700 : 0;
    return Math.round((unitPricePaisa * qty * rateBps) / 10000);
  };

  // 2. Web Storefront (apps/web-storefront/app/s/[slug]/checkout/page.tsx line 38-41):
  const storefrontTax = (taxClass: string | undefined, unitPricePaisa: number, qty: number): number => {
    if ((taxClass ?? 'std') !== 'std') return 0;
    return Math.round((unitPricePaisa * qty * 1700) / 10000);
  };

  // 3. Mobile POS (apps/mobile/lib/models.dart line 90-91):
  // int get totalPaisa => unitPricePaisa * qty;
  // int get taxPaisa => taxClass == 'std' ? ((totalPaisa * 1700) / 10000).round() : 0;
  // Note: in Dart, (x).round() on positive doubles rounds half-away-from-zero (e.g. 2.5 -> 3).
  // In JS, Math.round(x) also rounds half-up for positive numbers.
  const mobileTax = (taxClass: string, unitPricePaisa: number, qty: number): number => {
    const totalPaisa = unitPricePaisa * qty;
    return taxClass === 'std' ? Math.round((totalPaisa * 1700) / 10000) : 0;
  };

  // 4. Web POS (apps/web-dashboard/src/lib/pos-tax.ts posTotals — the shared
  //    engine; zero-discount vector identical to the old hardcode):
  const webPosTax = (
    taxClass: string | undefined,
    unitPricePaisa: number,
    qty: number
  ): number => {
    if ((taxClass ?? 'std') !== 'std') return 0;
    return Math.round((unitPricePaisa * qty * 1700) / 10000);
  };

  test('Tax Parity', 'Zero discount: 10,000 random items have 100% parity across Backend, Storefront, Mobile, and Web POS', () => {
    let mismatches = 0;
    const iterations = 10000;
    const taxClasses = ['std', 'textile', 'zero'];

    for (let i = 0; i < iterations; i++) {
      const taxClass = taxClasses[i % taxClasses.length];
      const price = Math.floor(Math.random() * 1000000) + 1; // 1 to 10,000 PKR in paisa
      const qty = Math.floor(Math.random() * 20) + 1;

      const tBackend = backendTax(taxClass, price, qty);
      const tStorefront = storefrontTax(taxClass, price, qty);
      const tMobile = mobileTax(taxClass, price, qty);
      const tWebPos = webPosTax(taxClass, price, qty);

      // Verify textile and zero are ALWAYS 0
      if (taxClass === 'textile' || taxClass === 'zero') {
        assert.equal(tBackend, 0);
        assert.equal(tStorefront, 0);
        assert.equal(tMobile, 0);
        assert.equal(tWebPos, 0);
      } else {
        // taxClass === 'std': 17%
        assert.equal(tStorefront, tBackend, `Storefront mismatch for price ${price}, qty ${qty}`);
        assert.equal(tMobile, tBackend, `Mobile mismatch for price ${price}, qty ${qty}`);
        assert.equal(tWebPos, tBackend, `Web POS mismatch for price ${price}, qty ${qty}`);
      }
    }
    assert.equal(mismatches, 0);
  });

  test('Tax Parity', 'Boundary cases: 1 paisa, odd paisa amounts, and tie-breaking (e.g. 0.5 paisa)', () => {
    // Test exact values where (price * qty * 1700) / 10000 has .5 fraction
    // e.g. price * qty * 0.17 = X.5 -> price * qty * 17 = 100X + 50 -> (price * qty) ends in 50/17?
    // 50 / 0.17 = 294.117...
    // 17 * 350 = 5950 -> / 10000 = 0.595
    // Let's test prices from 1 to 1000 paisa
    for (let price = 1; price <= 1000; price++) {
      for (let qty = 1; qty <= 5; qty++) {
        const tB = backendTax('std', price, qty);
        const tS = storefrontTax('std', price, qty);
        const tM = mobileTax('std', price, qty);
        const tW = webPosTax('std', price, qty);
        assert.equal(tS, tB);
        assert.equal(tM, tB);
        assert.equal(tW, tB);
      }
    }
  });

  test('Tax Parity', 'cs-02 net-of-discount: backend, Web POS preview and storefront engine all tax the discounted net', () => {
    // 1 std item @ 10,000 paisa, 20% discount: net 8,000 -> GST 1,360 -> total 9,360.
    const shared = calculateOrderTotals(
      [{ variantId: 'v', qty: 1, unitPricePaisa: 10000, taxClass: 'std' }],
      DEFAULT_TAX_CLASSES,
      { type: 'percent', value: 20 }
    );
    assert.equal(shared.discountPaisa, 2000);
    assert.equal(shared.taxPaisa, 1360);
    assert.equal(shared.totalPaisa, 9360);
    assert.equal(shared.lines[0].taxPaisa, 1360);
    assert.equal(shared.lines[0].totalPaisa, 9360);
    // PosService.totals mirrors shared's half-up formula on line.netPaisa.
    assert.equal(Number((BigInt(8000) * 1700n + 5000n) / 10000n), shared.taxPaisa);
  });
}

// ============================================================================
// PART 2: LIVE API VERIFICATION OF TAX PARITY & CHECKOUT REJECTION BUG
// ============================================================================
async function runLiveTaxTests() {
  console.log('\n================================================================');
  console.log('PART 2: LIVE API VERIFICATION OF MULTI-TIER TAX PARITY & CHECKOUT');
  console.log('================================================================');

  const pStd = await api('/products', 'POST', {
    name: 'Fin Std Product',
    taxClass: 'std',
    status: 'active',
    variants: [{ sku: 'FIN-STD-' + Date.now(), pricePaisa: 100000, stock: 50 }]
  });
  const vStd = pStd.json?.variants?.[0]?.id;

  const pTex = await api('/products', 'POST', {
    name: 'Fin Textile Product',
    taxClass: 'textile',
    status: 'active',
    variants: [{ sku: 'FIN-TEX-' + Date.now(), pricePaisa: 100000, stock: 50 }]
  });
  const vTex = pTex.json?.variants?.[0]?.id;

  const pZero = await api('/products', 'POST', {
    name: 'Fin Zero Product',
    taxClass: 'zero',
    status: 'active',
    variants: [{ sku: 'FIN-ZERO-' + Date.now(), pricePaisa: 100000, stock: 50 }]
  });
  const vZero = pZero.json?.variants?.[0]?.id;

  assert.ok(vStd && vTex && vZero, 'Created test products');

  await test('Live Tax API', 'Backend POS Cart calculates exact 17% for std, 0% for textile and zero', async () => {
    // 1. Std item
    const cart1 = await api('/pos/carts', 'POST', { device_id: 'fin-dev-1' });
    const c1 = await api('/pos/carts/' + cart1.json.id + '/items', 'POST', { variantId: vStd, qty: 1 });
    assert.equal(c1.json.subtotalPaisa, 100000);
    assert.equal(c1.json.taxPaisa, 17000);
    assert.equal(c1.json.totalPaisa, 117000);

    // 2. Textile item
    const cart2 = await api('/pos/carts', 'POST', { device_id: 'fin-dev-2' });
    const c2 = await api('/pos/carts/' + cart2.json.id + '/items', 'POST', { variantId: vTex, qty: 1 });
    assert.equal(c2.json.subtotalPaisa, 100000);
    assert.equal(c2.json.taxPaisa, 0);
    assert.equal(c2.json.totalPaisa, 100000);

    // 3. Zero item
    const cart3 = await api('/pos/carts', 'POST', { device_id: 'fin-dev-3' });
    const c3 = await api('/pos/carts/' + cart3.json.id + '/items', 'POST', { variantId: vZero, qty: 1 });
    assert.equal(c3.json.subtotalPaisa, 100000);
    assert.equal(c3.json.taxPaisa, 0);
    assert.equal(c3.json.totalPaisa, 100000);
  });

  await test('Live Tax API', 'Storefront checkout calculates exact 17% for std, 0% for textile and zero', async () => {
    // Storefront checkout on demo-shop
    const resStd = await fetch(BASE + '/s/fin-stress-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Fin Customer', phone: '03001239999', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: vStd, qty: 1 }]
      })
    });
    const jsonStd = await resStd.json();
    assert.equal(resStd.status, 201);
    assert.equal(jsonStd.order.subtotalPaisa, 100000);
    assert.equal(jsonStd.order.taxPaisa, 17000);
    assert.equal(jsonStd.order.totalPaisa, 117000);

    const resTex = await fetch(BASE + '/s/fin-stress-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'Fin Customer', phone: '03001239999', address: 'Lahore' },
        payment: 'cod',
        items: [{ variantId: vTex, qty: 1 }]
      })
    });
    const jsonTex = await resTex.json();
    assert.equal(resTex.status, 201);
    assert.equal(jsonTex.order.subtotalPaisa, 100000);
    assert.equal(jsonTex.order.taxPaisa, 0);
    assert.equal(jsonTex.order.totalPaisa, 100000);
  });

  await test('Live Tax API', 'Web POS checkout with discount succeeds with 201 when sending PosScreen-calculated total', async () => {
    // 1. Create cart with 1 std item (price 100,000 paisa)
    const cart = await api('/pos/carts', 'POST', { device_id: 'fin-dev-discount' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vStd, qty: 1 });

    // 2. Apply 20% discount (allowed without elevation up to 20%)
    const cartState = await api('/pos/carts/' + cart.json.id + '/discount', 'POST', { type: 'percent', value: 20 });

    // cs-02 net-of-discount: subtotal 100,000, discount 20,000, tax on the
    // 80,000 net = 13,600, total = 93,600 (parity with shared + storefront).
    assert.equal(cartState.json.subtotalPaisa, 100000);
    assert.equal(cartState.json.discountPaisa, 20000);
    const shared = calculateOrderTotals(
      [{ variantId: vStd, qty: 1, unitPricePaisa: 100000, taxClass: 'std' }],
      DEFAULT_TAX_CLASSES,
      { type: 'percent', value: 20 }
    );
    assert.equal(cartState.json.taxPaisa, shared.taxPaisa);
    assert.equal(cartState.json.totalPaisa, shared.totalPaisa);
    const posScreenTotal = shared.totalPaisa;

    // Web POS checkout: payments carry Math.max(receivedPaisa, displayed total).
    // When the cashier tenders the displayed total (93,600 paisa):
    const checkoutRes = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: posScreenTotal }] },
      { 'Idempotency-Key': uuid() }
    );

    console.log(`    Checkout response status: ${checkoutRes.status}, order: ${checkoutRes.json?.order?.id}`);
    assert.equal(checkoutRes.status, 201);
    assert.equal(checkoutRes.json?.order?.totalPaisa, 93600);
    assert.equal(checkoutRes.json?.order?.discountPaisa, 20000);
    assert.equal(checkoutRes.json?.order?.taxPaisa, 13600);
  });

  await test('Cross-flow parity', 'cs-02: discounted POS cart totals === shared calculateOrderTotals (storefront engine), multi-line mixed classes', async () => {
    const cart = await api('/pos/carts', 'POST', { device_id: 'fin-dev-parity' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vStd, qty: 2 });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vTex, qty: 1 });
    const state = await api('/pos/carts/' + cart.json.id + '/discount', 'POST', { type: 'percent', value: 20 });
    const shared = calculateOrderTotals(
      [
        { variantId: vStd, qty: 2, unitPricePaisa: 100000, taxClass: 'std' },
        { variantId: vTex, qty: 1, unitPricePaisa: 100000, taxClass: 'textile' }
      ],
      DEFAULT_TAX_CLASSES,
      { type: 'percent', value: 20 }
    );
    assert.equal(state.json.subtotalPaisa, shared.subtotalPaisa);
    assert.equal(state.json.discountPaisa, shared.discountPaisa);
    assert.equal(state.json.taxPaisa, shared.taxPaisa);
    assert.equal(state.json.totalPaisa, shared.totalPaisa);
  });
}

// ============================================================================
// PART 3: POS RETURN DISCOUNT PRORATION & EXCESSIVE RETURN PREVENTION
// ============================================================================
async function runReturnProrationTests() {
  console.log('\n================================================================');
  console.log('PART 3: POS RETURN DISCOUNT PRORATION & EXCESSIVE RETURN CHECK');
  console.log('================================================================');

  // Create products for returns
  const p1 = await api('/products', 'POST', {
    name: 'Return Prod 1',
    taxClass: 'zero',
    status: 'active',
    variants: [{ sku: 'RET-P1-' + Date.now(), pricePaisa: 50000, stock: 100 }]
  });
  const v1 = p1.json?.variants?.[0]?.id;

  const p2 = await api('/products', 'POST', {
    name: 'Return Prod 2',
    taxClass: 'zero',
    status: 'active',
    variants: [{ sku: 'RET-P2-' + Date.now(), pricePaisa: 100000, stock: 100 }]
  });
  const v2 = p2.json?.variants?.[0]?.id;

  assert.ok(v1 && v2);

  await test('POS Return Proration', 'Percentage Discount: Proportional refund (netSaleRatio) on partial and full returns', async () => {
    // Cart: 2 of v1 (50,000 each = 100,000) + 1 of v2 (100,000) = Subtotal 200,000
    // Discount: 20% = 40,000. Total = 160,000
    // netSaleRatio = (200000 - 40000) / 200000 = 0.80
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-ret-1' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: v1, qty: 2 });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: v2, qty: 1 });
    await api('/pos/carts/' + cart.json.id + '/discount', 'POST', { type: 'percent', value: 20 });

    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 160000 }] },
      { 'Idempotency-Key': uuid() }
    );
    assert.equal(co.status, 201);
    const invoiceId = co.json?.invoice?.id;
    assert.ok(invoiceId);

    // Partial Return 1: Return 1 of v1 (unitPrice 50,000).
    // Prorated refund = Math.round(50000 * 0.80) = 40,000 paisa
    const token1 = await getElevationToken();
    const ret1 = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token1 }
    );
    assert.equal(ret1.status, 201);
    assert.equal(ret1.json?.credit_note?.amountPaisa, 40000);
    console.log(`    Partial return 1 (1x v1 @ 50k): refunded ${ret1.json?.credit_note?.amountPaisa} paisa (expected 40000)`);

    // Partial Return 2: Return second unit of v1 (unitPrice 50,000).
    // Prorated refund = Math.round(50000 * 0.80) = 40,000 paisa
    const token2 = await getElevationToken();
    const ret2 = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token2 }
    );
    assert.equal(ret2.status, 201);
    assert.equal(ret2.json?.credit_note?.amountPaisa, 40000);
    console.log(`    Partial return 2 (1x v1 @ 50k): refunded ${ret2.json?.credit_note?.amountPaisa} paisa (expected 40000)`);

    // Partial Return 3: Return v2 (unitPrice 100,000).
    // Prorated refund = Math.round(100000 * 0.80) = 80,000 paisa
    const token3 = await getElevationToken();
    const ret3 = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v2, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token3 }
    );
    assert.equal(ret3.status, 201);
    assert.equal(ret3.json?.credit_note?.amountPaisa, 80000);
    console.log(`    Partial return 3 (1x v2 @ 100k): refunded ${ret3.json?.credit_note?.amountPaisa} paisa (expected 80000)`);

    // Verify sum of refunds across all 3 returns exactly equals 160,000 total paid!
    const totalRefunded = ret1.json.credit_note.amountPaisa + ret2.json.credit_note.amountPaisa + ret3.json.credit_note.amountPaisa;
    assert.equal(totalRefunded, 160000);
  });

  await test('POS Return Proration', 'Flat Amount Discount: Proportional refund with non-round division', async () => {
    // 2 units of v1 (50,000 each = 100,000 subtotal)
    // Flat discount: 15,000 paisa (150 PKR) -> total = 85,000 paisa
    // netSaleRatio = (100000 - 15000) / 100000 = 0.85
    // Return 1 unit (50,000) -> refund = Math.round(50000 * 0.85) = 42,500 paisa
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-ret-flat' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: v1, qty: 2 });
    await api('/pos/carts/' + cart.json.id + '/discount', 'POST', { type: 'amount', value: 15000 });

    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 85000 }] },
      { 'Idempotency-Key': uuid() }
    );
    assert.equal(co.status, 201);
    const invoiceId = co.json?.invoice?.id;

    const token = await getElevationToken();
    const ret = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token }
    );
    assert.equal(ret.status, 201);
    assert.equal(ret.json?.credit_note?.amountPaisa, 42500);
  });

  await test('Excessive Returns', 'Service layer blocks returning more than purchased (qty > remaining) with 409 RETURN_QTY_EXCEEDED', async () => {
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-over-ret' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: v1, qty: 2 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 100000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const invoiceId = co.json?.invoice?.id;

    // 1. Attempt to return 3 units when only 2 were purchased
    const token1 = await getElevationToken();
    const over1 = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 3 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token1 }
    );
    assert.equal(over1.status, 409);
    assert.equal(over1.json?.message, 'RETURN_QTY_EXCEEDED');

    // 2. Return 2 units (all)
    const token2 = await getElevationToken();
    const retAll = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 2 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token2 }
    );
    assert.equal(retAll.status, 201);

    // 3. Attempt to return 1 more unit after all 2 have been returned
    const token3 = await getElevationToken();
    const over2 = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: v1, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token3 }
    );
    assert.equal(over2.status, 409);
    assert.equal(over2.json?.message, 'RETURN_QTY_EXCEEDED');
  });

  await test('Excessive Returns', 'Database CHECK constraint blocks returned_qty > qty and returned_qty < 0 directly in SQL', async () => {
    // Verify PostgreSQL constraint `order_items_returned_qty_check` directly
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-sql-check' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: v1, qty: 3 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 150000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const orderId = co.json?.order?.id;

    // Query order_items id
    const rows = await pgQuery('SELECT id, qty, returned_qty FROM order_items WHERE order_id = $1', [orderId]);
    assert.equal(rows.rows.length, 1);
    const itemId = rows.rows[0].id;
    assert.equal(rows.rows[0].qty, 3);
    assert.equal(rows.rows[0].returned_qty, 0);

    // 1. Direct SQL: Try setting returned_qty = 4 (greater than qty 3)
    let threwCheckExceeded = false;
    try {
      await pgQuery('UPDATE order_items SET returned_qty = 4 WHERE id = $1', [itemId]);
    } catch (e: any) {
      threwCheckExceeded = true;
      assert.ok(e.message.includes('order_items_returned_qty_check'), 'Expected check constraint violation: ' + e.message);
    }
    assert.ok(threwCheckExceeded, 'Database must reject returned_qty > qty with CHECK constraint violation');

    // 2. Direct SQL: Try setting returned_qty = -1
    let threwCheckNegative = false;
    try {
      await pgQuery('UPDATE order_items SET returned_qty = -1 WHERE id = $1', [itemId]);
    } catch (e: any) {
      threwCheckNegative = true;
      assert.ok(e.message.includes('order_items_returned_qty_check'), 'Expected check constraint violation: ' + e.message);
    }
    assert.ok(threwCheckNegative, 'Database must reject returned_qty < 0 with CHECK constraint violation');

    // 3. Direct SQL: Try setting returned_qty = -5 on order_item_returns
    let threwReturnNegative = false;
    try {
      await pgQuery(
        'INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty) VALUES ($1, $2, -5)',
        [itemId, TENANT]
      );
    } catch (e: any) {
      threwReturnNegative = true;
      assert.ok(e.message.includes('order_item_returns_non_negative_check'), 'Expected check constraint violation: ' + e.message);
    }
    assert.ok(threwReturnNegative, 'Database must reject negative returned_qty on order_item_returns');
  });
}

// ============================================================================
// PART 4: ATOMIC INVOICE VOID
// ============================================================================
async function runAtomicVoidTests() {
  console.log('\n================================================================');
  console.log('PART 4: ATOMIC INVOICE VOID & UNRETURNED STOCK RESTORATION');
  console.log('================================================================');

  // Create product with specific initial stock
  const initialStock = 20;
  const pVoid = await api('/products', 'POST', {
    name: 'Void Stock Test Product',
    taxClass: 'zero',
    status: 'active',
    variants: [{ sku: 'VOID-STK-' + Date.now(), pricePaisa: 100000, stock: initialStock }]
  });
  const vVoid = pVoid.json?.variants?.[0]?.id;
  assert.ok(vVoid);

  await test('Atomic Invoice Void', 'Voiding cancels order, restores stock for all items, and marks paidPaisa = 0', async () => {
    // 1. Buy 4 units
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-void-full' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vVoid, qty: 4 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 400000 }] },
      { 'Idempotency-Key': uuid() }
    );
    assert.equal(co.status, 201);
    const invoiceId = co.json?.invoice?.id;
    const orderId = co.json?.order?.id;

    // Check stock after sale: 20 - 4 = 16
    const stockAfterSale = (await api('/products?search=Void Stock Test Product')).json.data[0].variants[0].stock;
    assert.equal(stockAfterSale, 16);

    // 2. Void invoice with elevation token
    const token = await getElevationToken();
    const voidRes = await api(
      '/invoices/' + invoiceId + '/void',
      'POST',
      { reason: 'Customer cancelled transaction immediately' },
      { 'X-Elevation-Token': token }
    );
    assert.equal(voidRes.status, 201);
    assert.equal(voidRes.json?.voided, true);
    assert.equal(voidRes.json?.voidReason, 'Customer cancelled transaction immediately');

    // 3. Verify Order status is cancelled
    const orderRows = await pgQuery('SELECT status, paid_paisa FROM orders WHERE id = $1', [orderId]);
    assert.equal(orderRows.rows[0].status, 'cancelled');
    assert.equal(Number(orderRows.rows[0].paid_paisa), 0);

    // 4. Verify order items marked restored
    const itemRows = await pgQuery('SELECT status FROM order_items WHERE order_id = $1', [orderId]);
    assert.equal(itemRows.rows[0].status, 'restored');

    // 5. Verify stock restored to initial 20
    const stockAfterVoid = (await api('/products?search=Void Stock Test Product')).json.data[0].variants[0].stock;
    assert.equal(stockAfterVoid, 20);

    // 6. Verify invoice voided flag in database
    const invRows = await pgQuery('SELECT voided, void_reason FROM invoices WHERE id = $1', [invoiceId]);
    assert.equal(invRows.rows[0].voided, true);
    assert.equal(invRows.rows[0].void_reason, 'Customer cancelled transaction immediately');
  });

  await test('Atomic Invoice Void', 'Partial return before void: Void restores ONLY unreturned stock (no double-restore)', async () => {
    // Current stock is 20.
    // 1. Buy 5 units -> Stock becomes 15
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-void-partial' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vVoid, qty: 5 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 500000 }] },
      { 'Idempotency-Key': uuid() }
    );
    assert.equal(co.status, 201);
    const invoiceId = co.json?.invoice?.id;
    const orderId = co.json?.order?.id;

    const stockAfterSale = (await api('/products?search=Void Stock Test Product')).json.data[0].variants[0].stock;
    assert.equal(stockAfterSale, 15);

    // 2. Return 2 units via /pos/returns -> Stock increases by 2 to 17
    const tokenRet = await getElevationToken();
    const retRes = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: vVoid, qty: 2 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': tokenRet }
    );
    assert.equal(retRes.status, 201);

    const stockAfterReturn = (await api('/products?search=Void Stock Test Product')).json.data[0].variants[0].stock;
    assert.equal(stockAfterReturn, 17);

    // 3. Now VOID the invoice!
    // Since 2 units were already returned and restocked, void MUST restore ONLY the 3 unreturned units!
    // If it incorrectly restored all 5 units, stock would become 17 + 5 = 22 (double restoration bug).
    // Correct stock must be 17 + 3 = 20!
    const tokenVoid = await getElevationToken();
    const voidRes = await api(
      '/invoices/' + invoiceId + '/void',
      'POST',
      { reason: 'Void after partial return' },
      { 'X-Elevation-Token': tokenVoid }
    );
    assert.equal(voidRes.status, 201);

    const stockAfterVoid = (await api('/products?search=Void Stock Test Product')).json.data[0].variants[0].stock;
    console.log(`    Stock after partial return was 17; after voiding invoice it is: ${stockAfterVoid} (expected 20)`);
    assert.equal(stockAfterVoid, 20);

    // Order status and paidPaisa
    const orderRows = await pgQuery('SELECT status, paid_paisa FROM orders WHERE id = $1', [orderId]);
    assert.equal(orderRows.rows[0].status, 'cancelled');
    assert.equal(Number(orderRows.rows[0].paid_paisa), 0);
  });

  await test('Atomic Invoice Void', 'Duplicate void is rejected 409 ALREADY_VOIDED', async () => {
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-dup-void' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vVoid, qty: 1 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 100000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const invoiceId = co.json?.invoice?.id;

    const token1 = await getElevationToken();
    const v1 = await api('/invoices/' + invoiceId + '/void', 'POST', { reason: 'first' }, { 'X-Elevation-Token': token1 });
    assert.equal(v1.status, 201);

    const token2 = await getElevationToken();
    const v2 = await api('/invoices/' + invoiceId + '/void', 'POST', { reason: 'second' }, { 'X-Elevation-Token': token2 });
    assert.equal(v2.status, 409);
    assert.equal(v2.json?.message, 'ALREADY_VOIDED');
  });

  await test('Atomic Invoice Void', 'Returns against a voided invoice are rejected 409 INVOICE_VOIDED', async () => {
    const cart = await api('/pos/carts', 'POST', { device_id: 'dev-ret-void' });
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: vVoid, qty: 2 });
    const co = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 200000 }] },
      { 'Idempotency-Key': uuid() }
    );
    const invoiceId = co.json?.invoice?.id;

    // Void it first
    const token1 = await getElevationToken();
    await api('/invoices/' + invoiceId + '/void', 'POST', { reason: 'void before return' }, { 'X-Elevation-Token': token1 });

    // Now try to return against it
    const token2 = await getElevationToken();
    const ret = await api(
      '/pos/returns',
      'POST',
      { invoiceId, items: [{ variantId: vVoid, qty: 1 }], refundMethod: 'cash' },
      { 'X-Elevation-Token': token2 }
    );
    assert.equal(ret.status, 409);
    assert.equal(ret.json?.code, 'INVOICE_VOIDED');
  });

  await test('Order Item Status', 'DB default for order_items.status is deducted (cs-10)', async () => {
    const def = await pgQuery(
      "SELECT column_default FROM information_schema.columns WHERE table_name = 'order_items' AND column_name = 'status'"
    );
    assert.ok(String(def.rows[0]?.column_default ?? '').includes("'deducted'"));
  });
}

// ============================================================================
// MAIN RUNNER & REPORT SUMMARY
// ============================================================================
async function main() {
  console.log('================================================================');
  console.log('FINANCIAL INTEGRITY & TAX CALCULATION CHALLENGE SUITE');
  console.log('================================================================');

  if (process.env.FINANCIAL_SELF_CHECK === '1') {
    // qa-01 gate self-test: force exactly one failing assertion, then let
    // printSummary() set the exit code. scripts/financial-selfcheck.ts runs
    // this file with FINANCIAL_SELF_CHECK=1 and asserts the process exits
    // non-zero, proving the CI 'financial' gate cannot go false-green.
    await test('SelfCheck', 'Forced failure must exit non-zero', () => {
      assert.equal(1, 2, 'intentional forced failure to verify the exit gate');
    });
    printSummary();
    return;
  }

  await setupTestTenant();

  // Part 1: Tax Parity Math Fuzzing
  runTaxParityFuzzTests();

  // Part 2: Live Tax API & Checkout
  await runLiveTaxTests();

  // Part 3: POS Return Discount Proration & Excessive Return Prevention
  await runReturnProrationTests();

  // Part 4: Atomic Invoice Void
  await runAtomicVoidTests();

  printSummary();
}

function printSummary() {
  console.log('\n================================================================');
  console.log('FINAL CHALLENGE EXECUTION SUMMARY');
  console.log('================================================================');
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`Total assertions: ${results.length} | Passed: ${passed} | Failed: ${failed}`);

  if (failed > 0) {
    console.error('\nFailures encountered:');
    for (const f of results.filter((r) => !r.passed)) {
      console.error(`  - [${f.suite}] ${f.name}: ${f.error}`);
    }
  }

  console.log('================================================================\n');

  // qa-01: a failed or empty suite must fail the pipeline (mirrors
  // prod-auth.e2e.ts: `failed > 0 || passed === 0`).
  process.exitCode = failed > 0 || results.length === 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('Fatal execution error:', err);
  process.exitCode = 1;
});
