// End-to-end verification suite: runs against a live API instance and asserts
// the platform's core behaviors (tenant isolation, atomic checkout,
// idempotency, BR-11 transitions, returns, billing, notifications).
//
//   pnpm --filter @clothmarket/api test:e2e
//   (requires the API running: pnpm dev:api)

import { Client } from 'pg';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const BASE = process.env.E2E_BASE ?? 'http://localhost:3000/api/v1';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
// Under least privilege (013) the app role cannot write tenants; tenant
// provisioning in this suite uses the superuser connection when available
// (in CI the app role IS the superuser, so the fallback suffices).
const SUPER_URL = process.env.PG_SUPER_URL;
// Isolated test tenant (separate from the demo tenant in migrations).
const TENANT = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const DEMO = '11111111-1111-4111-8111-111111111111';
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

// Onboarding creates the tenants row before catalog/order writes can
// reference it (FK); the suite seeds its own test tenants directly.
async function ensureTenants(): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  await client.query(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'E2E Test Shop', 'approved'), ($3, $4, 'E2E Other Shop', 'approved') ON CONFLICT (id) DO NOTHING",
    [TENANT, 'e2e-shop', OTHER, 'e2e-other']
  );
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
    console.log('  ✗ ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 200) : ''));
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
    /* non-JSON */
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
  // Loyalty balances accumulate across suite runs: baseline before any
  // checkout earns points.
  const loyaltyBaseResp = await api('/loyalty?phone=03009990000');
  const loyaltyBase = typeof loyaltyBaseResp.json?.balance === 'number' ? loyaltyBaseResp.json.balance : 0;
  console.log('\n=== 1. Health ===');
  {
    const r = await api('/health');
    check('health 200', r.status === 200, r.status);
  }

  console.log('\n=== 2. Tenant isolation (catalog) ===');
  let productId = '';
  let variantId = '';
  // Per-run SKU keeps the suite idempotent (SKUs are unique per tenant).
  const sku = 'E2E-KAM-' + Date.now();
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

  console.log('\n=== 3. POS checkout (atomic + idempotent) ===');
  let orderId = '';
  let invoiceId = '';
  let orderNumber = '';
  {
    const cart = await api('/pos/carts', 'POST', { device_id: 'e2e-device' });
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
    const co = await api(
      '/pos/carts/' + cartId + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 540000 }] },
      { 'Idempotency-Key': key }
    );
    check('checkout 201', co.status === 201, co.status);
    orderId = co.json?.order?.id ?? '';
    invoiceId = co.json?.invoice?.id ?? '';
    orderNumber = co.json?.order?.number ?? '';
    check('totals: 2×300000 − 10% = 540000', co.json?.order?.totalPaisa === 540000, co.json?.order?.totalPaisa);

    const replay = await api(
      '/pos/carts/' + cartId + '/checkout',
      'POST',
      { payments: [{ method: 'cash', amountPaisa: 540000 }] },
      { 'Idempotency-Key': key }
    );
    check('idempotent replay returns same order', replay.json?.order?.number === orderNumber, replay.json?.order?.number);

    const after = await api('/products?search=' + sku);
    check('stock deducted (10 → 8)', after.json?.data?.[0]?.variants?.[0]?.stock === 8, after.json?.data?.[0]?.variants?.[0]?.stock);

    // BR-10: discounts above the threshold require a PIN-verified elevation
    // token issued by /auth/pin/verify (OTP purpose pos_sensitive).
    const pinCart = await api('/pos/carts', 'POST', { device_id: 'e2e-pin' });
    await api('/pos/carts/' + pinCart.json.id + '/items', 'POST', { variantId, qty: 1 });
    const pinReq = await api('/auth/otp/request', 'POST', { phone: '03009998888', purpose: 'pos_sensitive' });
    check('elevation OTP requested 201', pinReq.status === 201 && !!pinReq.json?.devCode, pinReq.status);
    const pinVerify = await api('/auth/pin/verify', 'POST', {
      phone: '03009998888',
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

  console.log('\n=== 4. Orders: transitions (BR-11) ===');
  {
    const bad = await api('/orders/' + orderId + '/status', 'POST', { to: 'delivered' });
    check('confirmed → delivered rejected 409', bad.status === 409, bad.status);

    const ok1 = await api('/orders/' + orderId + '/status', 'POST', { to: 'processing' });
    const ok2 = await api('/orders/' + orderId + '/status', 'POST', { to: 'shipped', tracking_no: 'E2E-TRK-1' });
    check('legal transitions succeed', ok1.status === 201 && ok2.status === 201 && ok2.json?.status === 'shipped');

    const otherOrders = await api('/orders', 'GET', undefined, { 'X-Dev-Tenant-Id': OTHER });
    check('orders isolated per tenant', Array.isArray(otherOrders.json?.data) && !otherOrders.json.data.some((o: any) => o.id === orderId));
  }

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
    const ret = await api(
      '/pos/returns',
      'POST',
      {
        invoiceId,
        items: [{ variantId, qty: 1 }],
        refundMethod: 'cash'
      },
      { 'X-Elevation-Token': elev }
    );
    check('return creates credit note', ret.status === 201 && ret.json?.restored === true, ret.json);

    const after = await api('/products?search=' + sku);
    check('stock restored (8 → 9)', after.json?.data?.[0]?.variants?.[0]?.stock === 9, after.json?.data?.[0]?.variants?.[0]?.stock);

    const z = await api('/pos/z-report');
    check('z-report aggregates the sale', z.status === 200 && z.json?.sales_count >= 1, z.json);
  }

  console.log('\n=== 6. Billing ===');
  {
    const plans = await api('/plans');
    check('plan catalogue served', plans.status === 200 && plans.json?.length >= 4, plans.json?.length);

    const sub = await api('/subscriptions/subscribe', 'POST', {
      plan_id: '10000000-0000-4000-8000-000000000003',
      cycle: 'monthly'
    });
    check('subscribe 201', sub.status === 201 && sub.json?.status === 'active', sub.json?.status);

    const cancel = await api('/subscriptions/cancel', 'POST', { reason: 'e2e' });
    check('cancel works', cancel.status === 201 && cancel.json?.status === 'cancelled');
  }

  console.log('\n=== 7. Notifications ===');
  {
    const list = await api('/notifications');
    const hasSale = Array.isArray(list.json) && list.json.some((n: any) => n.template === 'sale_completed');
    check('sale_completed notification persisted', hasSale, list.json);
  }

  console.log('\n=== 8. Admin ===');
  {
    const denied = await api('/admin/shops');
    check('non-admin blocked 403', denied.status === 403, denied.status);

    const ok = await api('/admin/shops', 'GET', undefined, { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' });
    check('admin can list shops', ok.status === 200 && Array.isArray(ok.json));

    const log = await api('/admin/audit-log', 'GET', undefined, { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' });
    check('audit log readable', log.status === 200 && Array.isArray(log.json) && log.json.length > 0, log.json?.length);
  }

  console.log('\n=== 9. Storefront (public) ===');
  {
    const shop = await fetch(BASE + '/s/demo-shop');
    check('public shop 200', shop.status === 200, shop.status);

    const zones = await fetch(BASE + '/s/demo-shop/zones');
    check('public zones 200 (delivery zones for checkout)', zones.status === 200, zones.status);

    const track = await fetch(BASE + '/track/' + orderNumber + '?phone=03009990000');
    check('public tracking of POS order (security definer)', track.status === 200, track.status);
  }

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

    const empty = await fetch(BASE + '/marketplace/search?q=zzz-no-such-thing');
    const emptyJson = await empty.json();
    check('no-match search returns empty', Array.isArray(emptyJson) && emptyJson.length === 0);
  }

  console.log('\n=== 11. Loyalty points (P2) ===');
  {
    const bal = await api('/loyalty?phone=03009990000');
    check('points earned on POS checkout (+54)',
      bal.status === 200 && bal.json?.balance === loyaltyBase + 54, bal.json?.balance);

    const lcart = await api('/pos/carts', 'POST', { device_id: 'e2e-loyalty' });
    const lcartId = lcart.json?.id ?? '';
    await api('/pos/carts/' + lcartId + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcartId + '/customer', 'POST', { phone: '03009990000' });
    const co = await api('/pos/carts/' + lcartId + '/checkout', 'POST', {
      payments: [{ method: 'cash', amountPaisa: 294600 }],
      redeem_points: 54
    }, { 'Idempotency-Key': uuid() });
    check('redeem 54 points → Rs 5,400 discount (300,000 → 294,600)',
      co.status === 201 && co.json?.order?.totalPaisa === 294600, co.json?.order?.totalPaisa);

    const bal2 = await api('/loyalty?phone=03009990000');
    check('balance after redeem + earn = base + 29', bal2.json?.balance === loyaltyBase + 29, bal2.json?.balance);
    check('ledger history has 3 entries', Array.isArray(bal2.json?.history) && bal2.json.history.length >= 3, bal2.json?.history?.length);

    const lcart2 = await api('/pos/carts', 'POST', { device_id: 'e2e-loyalty-2' });
    const lcart2Id = lcart2.json?.id ?? '';
    await api('/pos/carts/' + lcart2Id + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + lcart2Id + '/customer', 'POST', { phone: '03009990000' });
    const over = await api('/pos/carts/' + lcart2Id + '/checkout', 'POST', {
      payments: [{ method: 'cash', amountPaisa: 1000000 }],
      redeem_points: 999999
    }, { 'Idempotency-Key': uuid() });
    check('overspend points rejected 409', over.status === 409, over.status);
  }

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

    // Webhook registration + signed delivery on order.created
    const wh = await api('/webhooks', 'POST', { url: 'http://127.0.0.1:' + port + '/hook' });
    check('webhook registered (secret returned once)', wh.status === 201 && typeof wh.json?.secret === 'string', wh.status);
    const secret: string = wh.json?.secret ?? '';

    const wcart = await api('/pos/carts', 'POST', { device_id: 'e2e-webhook' });
    const wcartId = wcart.json?.id ?? '';
    await api('/pos/carts/' + wcartId + '/items', 'POST', { variantId, qty: 1 });
    await api('/pos/carts/' + wcartId + '/checkout', 'POST',
      { payments: [{ method: 'cash', amountPaisa: 300000 }] },
      { 'Idempotency-Key': uuid() });

    await new Promise((r) => setTimeout(r, 3000));
    const delivery = received.find((d) => d.headers['x-cm-event'] === 'order.created');
    check('webhook delivered with X-CM-Event', !!delivery, received.length);
    if (delivery && secret) {
      const expected = createHmac('sha256', secret).update(delivery.body).digest('hex');
      check('HMAC signature verifies', delivery.headers['x-cm-signature'] === expected);
      const parsed = JSON.parse(delivery.body);
      check('payload has event + data', parsed.event === 'order.created' && !!parsed.data?.order);
    }

    receiver.close();
  }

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
    const idemSku = 'E2E-IDEM-' + Date.now();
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
    const idemStock = (await api('/products?search=' + idemSku, 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    check('idempotent replay deducts stock once (4)', idemStock === 4, idemStock);

    // SEC-03: prepaid is rejected while no gateway is configured.
    const prepaid = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'T', phone: '03009997777' },
        payment: 'prepaid',
        items: [{ variantId: idemVariant, qty: 1 }]
      })
    });
    const prepaidJson = await prepaid.json();
    check(
      'prepaid checkout rejected without gateway',
      prepaid.status === 400 && prepaidJson?.code === 'PREPAID_UNAVAILABLE',
      prepaid.status
    );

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
    const stockBefore = (await api('/products?search=' + idemSku, 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    const cancelled = await api('/orders/' + cancelOrderId + '/status', 'POST', { to: 'cancelled' }, { 'X-Dev-Tenant-Id': DEMO });
    const stockAfter = (await api('/products?search=' + idemSku, 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO })).json
      ?.data?.[0]?.variants?.[0]?.stock;
    check('cancellation restores stock', cancelled.status === 201 && stockAfter === stockBefore + 1, {
      status: cancelled.status,
      stockBefore,
      stockAfter
    });

    // T9: returns can never exceed the sold quantity.
    const retSku = 'E2E-RET-' + Date.now();
    const retProd = await api('/products', 'POST', {
      name: 'E2E Return Product',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: retSku, pricePaisa: 200000, stock: 10 }]
    });
    const retVariant = retProd.json?.variants?.[0]?.id ?? '';
    const retCart = await api('/pos/carts', 'POST', { device_id: 'e2e-return-bound' });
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

  console.log('\n=== 14. Second-pass regressions (H-01..H-04, M-02..M-08) ===');
  {
    // H-01: amount discounts use paisa end-to-end (mobile-equivalent payload).
    const amtSku = 'E2E-AMT-' + Date.now();
    const amtProd = await api('/products', 'POST', {
      name: 'E2E Amount Discount',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: amtSku, pricePaisa: 300000, stock: 10 }]
    });
    const amtVariant = amtProd.json?.variants?.[0]?.id ?? '';
    const amtCart = await api('/pos/carts', 'POST', { device_id: 'e2e-amount-disc' });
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
    const e2eShop = await fetch(BASE + '/s/e2e-shop');
    check('DB-driven storefront serves e2e-shop', e2eShop.status === 200, e2eShop.status);

    // M-04: unknown delivery zone is rejected, not silently free.
    const demoProducts = await api('/products?status=active', 'GET', undefined, { 'X-Dev-Tenant-Id': DEMO });
    const demoVariant = demoProducts.json?.data?.[0]?.variants?.[0]?.id ?? '';
    const badZone = await fetch(BASE + '/s/demo-shop/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer: { name: 'T', phone: '03009994444' },
        payment: 'cod',
        zone_id: '99999999-9999-4999-8999-999999999999',
        items: [{ variantId: demoVariant, qty: 1 }]
      })
    });
    const badZoneJson = await badZone.json();
    check('unknown zone rejected 400 ZONE_NOT_FOUND', badZone.status === 400 && badZoneJson?.code === 'ZONE_NOT_FOUND', [badZone.status, badZoneJson?.code]);

    // H-02: admin lifecycle persists to the tenants table and is enforced.
    const suspended2 = await api('/admin/shops/' + TENANT + '/suspend', 'POST', undefined, { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' });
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
    const react2 = await api('/admin/shops/' + TENANT + '/reactivate', 'POST', undefined, { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' });
    check('admin suspension blocks API (403)', blocked2.status === 403, blocked2.status);
    const unblocked = await api('/products');
    check('admin reactivation restores access', react2.status === 201 && unblocked.status === 200, [react2.status, unblocked.status]);

    // BR-03: support-session token is now a usable scoped JWT.
    const session = await api('/admin/shops/' + TENANT + '/support-session', 'POST', { reason: 'e2e support' }, { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' });
    const scoped = session.json?.scoped_token ?? '';
    const scopedAccess = await fetch(BASE + '/products', { headers: { Authorization: 'Bearer ' + scoped } });
    check('support-session token accesses target tenant', scopedAccess.status === 200, scopedAccess.status);
  }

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
    const codSku = 'E2E-COD-' + Date.now();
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
    check('fulfill COD order', ful.status === 201, ful.status);
    const codDel = await api('/orders/' + codOrderId + '/cod-delivered', 'POST', { cod_amount_paisa: 100000 }, demHeaders);
    check(
      'cod-delivered records paid amount',
      codDel.status === 201 && codDel.json?.order?.paidPaisa === 100000,
      [codDel.status, codDel.json?.order?.paidPaisa]
    );

    const overId = await makeCodOrder('03008882222');
    await api('/orders/' + overId + '/status', 'POST', { to: 'confirmed' }, demHeaders);
    await api('/orders/' + overId + '/status', 'POST', { to: 'processing' }, demHeaders);
    await api('/orders/' + overId + '/fulfill', 'POST', { courier: 'tcs', tracking_no: 'E2E-TRK-COD2' }, demHeaders);
    const codBad = await api('/orders/' + overId + '/cod-delivered', 'POST', { cod_amount_paisa: 999999999 }, demHeaders);
    check('COD over total rejected 400', codBad.status === 400 && codBad.json?.code === 'COD_EXCEEDS_TOTAL', [codBad.status, codBad.json?.code]);
  }

  console.log('\n=== 16. BR-10/BR-12: invoice void + negative stock PIN override ===');
  {
    const elev = await elevationToken();
    check('elevation token acquired', !!elev);
    const hdr = { 'X-Elevation-Token': elev };

    // FR-INV-004: invoice void is PIN-gated and audited.
    const voidSku = 'E2E-VOID-' + Date.now();
    const voidProd = await api('/products', 'POST', {
      name: 'E2E Void',
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: voidSku, pricePaisa: 100000, stock: 10 }]
    });
    const voidVariant = voidProd.json?.variants?.[0]?.id ?? '';
    const voidCart = await api('/pos/carts', 'POST', { device_id: 'e2e-void' });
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
    const negSku = 'E2E-NEG-' + Date.now();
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
    const negOk = await api(
      '/products/x/variants/' + negVariant + '/stock/adjust',
      'POST',
      { delta: -5, reason: 'damaged', allow_negative: true },
      hdr
    );
    check('negative stock with PIN + flag allowed', negOk.status === 201 && negOk.json?.stock === -4, [negOk.status, negOk.json?.stock]);
    const restore = await api('/products/x/variants/' + negVariant + '/stock/adjust', 'POST', {
      delta: 4,
      reason: 'count_adjustment'
    });
    check('stock restored to 0', restore.status === 201 && restore.json?.stock === 0, [restore.status, restore.json?.stock]);
  }

  console.log('\n=== 17. Staff management + RBAC (FR-AUTH-003/004) ===');
  {
    // Owner invites a staff member via the staff_invite OTP flow.
    const phone = '03007770001';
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
    const plans = await api('/plans');
    const planId = plans.json?.[0]?.id ?? '';
    const adminH = { 'X-Dev-User-Id': 'admin-1', 'X-Dev-Tenant-Id': '' };
    const sub = await api('/admin/shops/' + TENANT + '/subscribe', 'POST', { plan_id: planId, cycle: 'monthly' }, adminH);
    check('admin subscribes shop to plan', sub.status === 201 && !!sub.json?.planName, [sub.status, sub.json?.planName]);
    const me = await api('/subscriptions/me');
    check('subscription visible to tenant', me.status === 200 && !!me.json?.planName, me.status);
  }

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
      '2fa status reports enabled after enroll',
      statusOn.status === 200 && statusOn.json?.enabled === true,
      [statusOn.status, statusOn.json]
    );

    const verifyOk = await api('/auth/2fa/verify', 'POST', { phone: phone2, code: totpCode(secret) });
    check(
      '2fa verify accepts a valid code without mutating state',
      verifyOk.status === 201 && verifyOk.json?.valid === true,
      verifyOk.status
    );

    const verifyBad = await api('/auth/2fa/verify', 'POST', { phone: phone2, code: '000000' });
    check(
      '2fa verify rejects a wrong code 401',
      verifyBad.status === 401 && verifyBad.json?.code === 'TOTP_INVALID',
      [verifyBad.status, verifyBad.json?.code]
    );

    const noTotp = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: await freshLogin()
    });
    check(
      'login without totp rejected 401',
      noTotp.status === 401 && noTotp.json?.code === 'TOTP_REQUIRED',
      [noTotp.status, noTotp.json?.code]
    );

    const badTotp = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: await freshLogin(),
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
      code: await freshLogin(),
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

    const again = await api('/auth/otp/verify', 'POST', {
      phone: phone2,
      purpose: 'login',
      code: await freshLogin()
    });
    check('login without totp works after disable', again.status === 201 && !!again.json?.access_token, again.status);

    // FR-MKT-003: products with images surface the image in marketplace search.
    const imgSku = 'E2E-IMG-' + Date.now();
    await api('/products', 'POST', {
      name: 'E2E Imaged Kameez',
      taxClass: 'zero',
      status: 'active',
      images: ['https://example.com/kameez-1.jpg'],
      variants: [{ sku: imgSku, pricePaisa: 200000, stock: 3 }]
    });
    const imgSearch = await fetch(BASE + '/marketplace/search?q=' + imgSku);
    const imgJson = await imgSearch.json();
    check(
      'marketplace result carries product image',
      Array.isArray(imgJson) && imgJson.some((r: { sku: string; image: string | null }) => r.sku === imgSku && r.image === 'https://example.com/kameez-1.jpg'),
      imgJson?.length
    );
  }

  console.log('\n=== 19. Returns portal (FR-ORD-008) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const retSku = 'E2E-RET-' + Date.now();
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
      return { number: json?.order?.number ?? '' };
    };

    const orderA = await makeOrder('03008881111', 2);
    const track = await fetch(BASE + '/track/' + orderA.number + '?phone=03008881111');
    const trackJson = await track.json();
    const itemId = trackJson?.items?.[0]?.order_item_id ?? '';
    check('track includes items with order_item_id', track.status === 200 && !!itemId, itemId);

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
    check('track shows pending return quantity', track2Json?.items?.[0]?.pending_qty === 1, track2Json?.items?.[0]);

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
    const trackB = await fetch(BASE + '/track/' + orderB.number + '?phone=03008881112');
    const itemB = (await trackB.json())?.items?.[0]?.order_item_id ?? '';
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

  console.log('\n=== 20. Customer accounts (FR-STF-006) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    // Random phone per run: the OTP limiter is per-phone (5 per 10 min).
    const acctPhone = '0301' + String(10000000 + Math.floor(Math.random() * 89999999));

    // Order + return first, so the account view has data to show.
    const acctSku = 'E2E-ACC-' + Date.now();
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
    const trackC = await fetch(BASE + '/track/' + orderC.order.number + '?phone=' + acctPhone);
    const itemC = (await trackC.json())?.items?.[0]?.order_item_id ?? '';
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

  console.log('\n=== 21. Low-stock alerts + KPIs (FR-CAT-005 / FR-RPT-001) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const lowSku = 'E2E-LOW-' + Date.now();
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
      'kpis report low_stock_count',
      kpis.status === 200 && kpis.json?.low_stock_count >= 1,
      [kpis.status, kpis.json?.low_stock_count]
    );
    check(
      'kpis list the low-stock item',
      kpis.json?.low_stock_items?.some((i: { sku: string }) => i.sku === lowSku),
      kpis.json?.low_stock_items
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

  console.log('\n=== 22. Address book + checkout notification (FR-STF-006 / FR-NTF-002) ===');
  {
    const demHeaders = { 'X-Dev-Tenant-Id': DEMO };
    const acct2Phone = '0302' + String(10000000 + Math.floor(Math.random() * 89999999));

    const addrSku = 'E2E-ADDR-' + Date.now();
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
        variants: [{ sku: 'E2E-SEC-' + Date.now(), pricePaisa: 50000, stock: 2 }]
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

    // Non-cash POS payments are rejected without a gateway (H-2).
    const cart = await api('/pos/carts', 'POST', { device_id: 'e2e-sec-device' }, demHeaders);
    await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId: secVariant, qty: 1 }, demHeaders);
    const cardCheckout = await api(
      '/pos/carts/' + cart.json.id + '/checkout',
      'POST',
      { payments: [{ method: 'card', amountPaisa: 50000 }] },
      demHeaders
    );
    check(
      'card POS payment rejected without gateway',
      cardCheckout.status === 400 && cardCheckout.json?.code === 'GATEWAY_UNAVAILABLE',
      [cardCheckout.status, cardCheckout.json?.code]
    );
  }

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
        variants: [{ sku: 'E2E-OBX-' + Date.now(), pricePaisa: 100000, stock: 5 }]
      },
      demHeaders
    );
    const obVariant = obProd.json?.variants?.[0]?.id ?? '';
    const obCart = await api('/pos/carts', 'POST', { device_id: 'e2e-outbox-device' }, demHeaders);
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

  console.log('\n========================================');
  console.log('RESULTS: ' + passed + ' passed, ' + failed + ' failed');
  if (failed > 0) process.exitCode = 1;
}

void main().catch((err) => {
  console.error('E2E crashed:', err);
  process.exitCode = 1;
});
