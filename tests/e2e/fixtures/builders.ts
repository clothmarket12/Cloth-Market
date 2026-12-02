import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ApiClient } from '../harness/api-client.ts';
import { loginAdmin, loginOtp, setAndVerifyPin } from '../harness/auth.ts';
import { seedOtpChallenge } from '../harness/db.ts';

const RUN_PHONE_PREFIX = String((Math.floor(Math.random() * 900) + 100));
let phoneCounter = 0;
let slugCounter = 0;
let skuCounter = 0;

/**
 * Generates a unique 11-digit Pakistani mobile number (`03XXXXXXXXX`).
 */
export function uniquePhone(prefix = '0300'): string {
  if (!/^03\d{2}$/.test(prefix)) {
    throw new Error(`uniquePhone prefix must match /^03\\d{2}$/, got '${prefix}'`);
  }
  phoneCounter += 1;
  const seq = String(phoneCounter % 10000).padStart(4, '0');
  return `${prefix}${RUN_PHONE_PREFIX}${seq}`;
}

/**
 * Generates a unique shop slug matching `^[a-z0-9-]{3,30}$`.
 */
export function uniqueSlug(prefix = 'e2e'): string {
  slugCounter += 1;
  const cleanPrefix = prefix
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'e2e';
  const suffix = `${Date.now().toString(36).slice(-4)}${slugCounter.toString(36)}${randomBytes(2).toString('hex')}`;
  const maxPrefixLen = Math.max(3, 30 - suffix.length - 1);
  const head = cleanPrefix.slice(0, maxPrefixLen).replace(/-+$/g, '') || 'e2e';
  const slug = `${head}-${suffix}`.slice(0, 30).replace(/-+$/g, '');
  if (!/^[a-z0-9-]{3,30}$/.test(slug)) {
    throw new Error(`Generated invalid slug: ${slug}`);
  }
  return slug;
}

export function uniqueSku(prefix = 'SKU'): string {
  skuCounter += 1;
  const clean = prefix.toUpperCase().replace(/[^A-Z0-9-]+/g, '-').slice(0, 12) || 'SKU';
  return `${clean}-${Date.now().toString(36).toUpperCase().slice(-4)}-${skuCounter}`;
}

export interface ApprovedShopFixture {
  shopId: string;
  slug: string;
  name: string;
  city: string;
  ownerPhone: string;
  ownerUserId: string;
  ownerClient: ApiClient;
  ownerAccessToken: string;
  adminClient: ApiClient;
  refreshToken: string;
  elevationToken?: string;
}

export async function createApprovedShop(
  baseClient: ApiClient,
  opts: {
    slug?: string;
    name?: string;
    city?: string;
    ownerPhone?: string;
    ownerName?: string;
    managerPin?: string;
    superUrl?: string;
    adminClient?: ApiClient;
  } = {}
): Promise<ApprovedShopFixture> {
  const slug = opts.slug ?? uniqueSlug('shop');
  const name = opts.name ?? `E2E Shop ${slug}`;
  const city = opts.city ?? 'Lahore';
  const ownerPhone = opts.ownerPhone ?? uniquePhone('0301');
  const ownerName = opts.ownerName ?? `Owner ${slug}`;

  // APIDB-019: registration requires a shop_register OTP proving the owner
  // phone. Dev servers return devCode on the request; otherwise seed the
  // challenge through the super connection (same pattern as loginOtp).
  const otpReq = await baseClient.post<{ expiresIn: number; devCode?: string }>(
    '/auth/otp/request',
    { phone: ownerPhone, purpose: 'shop_register' }
  );
  let otpCode: string | undefined = otpReq.data?.devCode;
  if (!otpCode) {
    if (!opts.superUrl) {
      throw new Error(
        'shop_register OTP devCode not returned and superUrl not provided to seed verification code'
      );
    }
    otpCode = '654321';
    await seedOtpChallenge(opts.superUrl, ownerPhone, 'shop_register', otpCode);
  }

  const regRes = await baseClient.post<{
    id?: string;
    tenant_id?: string;
    slug: string;
    name: string;
    status: string;
  }>('/shops/register', {
    slug,
    name,
    city,
    owner_phone: ownerPhone,
    owner_name: ownerName,
    code: otpCode
  });
  assert.equal(
    regRes.status,
    201,
    `Shop registration failed for ${slug}: HTTP ${regRes.status} ${regRes.rawText}`
  );
  const shopId = regRes.data.tenant_id ?? regRes.data.id;
  assert.ok(shopId, `Missing shopId in register response: ${regRes.rawText}`);

  const adminClient =
    opts.adminClient ?? (await loginAdmin(baseClient, { superUrl: opts.superUrl })).client;
  const approveRes = await adminClient.post<{ status: string }>(
    `/admin/shops/${shopId}/approve`,
    {}
  );
  assert.equal(
    approveRes.status,
    201,
    `Shop approve failed for ${shopId}: HTTP ${approveRes.status} ${approveRes.rawText}`
  );

  const ownerLogin = await loginOtp(baseClient, {
    phone: ownerPhone,
    purpose: 'login',
    tenantId: shopId,
    superUrl: opts.superUrl,
    // P5-B03: the per-phone 60s OTP cooldown would otherwise reject this
    // login request — the shop_register request above inserted the phone's
    // most recent rate window seconds ago. Clear the phone's windows (and
    // any stale challenge) through the super connection first.
    clearRateLimit: true
  });

  let elevationToken: string | undefined;
  if (opts.managerPin) {
    const pinResult = await setAndVerifyPin(ownerLogin.client, {
      pin: opts.managerPin,
      phone: ownerPhone,
      tenantId: shopId
    });
    elevationToken = pinResult.elevationToken;
  }

  return {
    shopId,
    slug,
    name,
    city,
    ownerPhone,
    ownerUserId: ownerLogin.user.id,
    ownerClient: ownerLogin.client,
    ownerAccessToken: ownerLogin.accessToken,
    adminClient,
    refreshToken: ownerLogin.refreshToken,
    elevationToken
  };
}

export interface CategoryFixture {
  id: string;
  name: string;
  slug?: string;
}

export async function createCategory(
  ownerClient: ApiClient,
  opts: { name?: string; slug?: string; sortOrder?: number } = {}
): Promise<CategoryFixture> {
  const slug = opts.slug ?? uniqueSlug('cat');
  const name = opts.name ?? `Category ${slug}`;
  const res = await ownerClient.post<CategoryFixture>('/categories', {
    name,
    slug,
    sort_order: opts.sortOrder ?? 1
  });
  assert.equal(
    res.status,
    201,
    `Category create failed: HTTP ${res.status} ${res.rawText}`
  );
  return res.data;
}

export interface ProductVariantFixture {
  id: string;
  sku: string;
  pricePaisa: number;
  stock: number;
  barcode?: string;
}

export interface ProductFixture {
  id: string;
  name: string;
  taxClass: string;
  status: string;
  variants: ProductVariantFixture[];
}

export async function createProductWithVariant(
  ownerClient: ApiClient,
  opts: {
    name?: string;
    brand?: string;
    categoryId?: string;
    taxClass?: string;
    status?: 'draft' | 'active' | 'archived';
    sku?: string;
    pricePaisa?: number;
    compareAtPaisa?: number;
    stock?: number;
    lowStockThreshold?: number;
    barcode?: string;
    size?: string;
    color?: string;
  } = {}
): Promise<ProductFixture> {
  const sku = opts.sku ?? uniqueSku('ITEM');
  const res = await ownerClient.post<ProductFixture>('/products', {
    name: opts.name ?? `Kurta ${sku}`,
    brand: opts.brand ?? 'ClothMarket E2E',
    ...(opts.categoryId ? { categoryId: opts.categoryId } : {}),
    taxClass: opts.taxClass ?? 'textile',
    status: opts.status ?? 'active',
    variants: [
      {
        sku,
        size: opts.size ?? 'M',
        color: opts.color ?? 'Black',
        pricePaisa: opts.pricePaisa ?? 250000,
        ...(opts.compareAtPaisa !== undefined ? { compareAtPaisa: opts.compareAtPaisa } : {}),
        stock: opts.stock ?? 20,
        lowStockThreshold: opts.lowStockThreshold ?? 3,
        ...(opts.barcode ? { barcode: opts.barcode } : {})
      }
    ]
  });
  assert.equal(
    res.status,
    201,
    `Product create failed: HTTP ${res.status} ${res.rawText}`
  );
  assert.ok(res.data.variants?.length > 0, 'Expected at least 1 created variant');
  return res.data;
}

export interface ShippingZoneFixture {
  id: string;
  city: string;
  chargePaisa: number;
  freeAbovePaisa?: number | null;
  deliveryDays: number;
  active: boolean;
}

export async function createShippingZone(
  ownerClient: ApiClient,
  opts: {
    city?: string;
    areas?: string[];
    chargePaisa?: number;
    freeAbovePaisa?: number;
    deliveryDays?: number;
    active?: boolean;
  } = {}
): Promise<ShippingZoneFixture> {
  const res = await ownerClient.post<ShippingZoneFixture>('/shipping/zones', {
    city: opts.city ?? 'Lahore',
    areas: opts.areas ?? ['Gulberg', 'DHA'],
    charge_paisa: opts.chargePaisa ?? 20000,
    ...(opts.freeAbovePaisa !== undefined ? { free_above_paisa: opts.freeAbovePaisa } : {}),
    delivery_days: opts.deliveryDays ?? 2,
    active: opts.active ?? true
  });
  assert.equal(
    res.status,
    201,
    `Shipping zone create failed: HTTP ${res.status} ${res.rawText}`
  );
  return res.data;
}

export interface PosCheckoutResult {
  order: { id: string; number: string; totalPaisa: number; status: string };
  invoice: { id: string; number: string; totalPaisa: number; type: string };
  change_due_paisa: number;
}

export async function checkoutPosCart(
  staffOrOwnerClient: ApiClient,
  opts: {
    items: Array<{ variantId: string; qty: number }>;
    discount?: { type: 'percent' | 'amount'; value: number; reason?: string };
    customerPhone?: string;
    redeemPoints?: number;
    payments?: Array<{ method: 'cash'; amountPaisa: number }>;
    elevationToken?: string;
    idempotencyKey?: string;
    deviceId?: string;
  }
): Promise<PosCheckoutResult> {
  const openRes = await staffOrOwnerClient.post<{ id: string }>('/pos/carts', {
    device_id: opts.deviceId ?? `e2e-pos-${randomBytes(3).toString('hex')}`
  });
  assert.equal(openRes.status, 201, `POS cart open failed: ${openRes.rawText}`);
  const cartId = openRes.data.id;

  let latestTotal = 0;
  for (const item of opts.items) {
    const addRes = await staffOrOwnerClient.post<{ totalPaisa: number }>(`/pos/carts/${cartId}/items`, {
      variantId: item.variantId,
      qty: item.qty
    });
    assert.equal(addRes.status, 201, `POS add item failed: ${addRes.rawText}`);
    latestTotal = addRes.data.totalPaisa;
  }

  if (opts.discount) {
    const discRes = await staffOrOwnerClient.post<{ totalPaisa: number }>(
      `/pos/carts/${cartId}/discount`,
      opts.discount,
      opts.elevationToken ? { elevationToken: opts.elevationToken } : undefined
    );
    assert.equal(discRes.status, 201, `POS discount failed: ${discRes.rawText}`);
    latestTotal = discRes.data.totalPaisa;
  }

  if (opts.customerPhone) {
    const custRes = await staffOrOwnerClient.post(`/pos/carts/${cartId}/customer`, {
      phone: opts.customerPhone
    });
    assert.equal(custRes.status, 201, `POS customer attach failed: ${custRes.rawText}`);
  }

  const payments = opts.payments ?? [{ method: 'cash', amountPaisa: latestTotal }];
  const checkoutRes = await staffOrOwnerClient.post<PosCheckoutResult>(
    `/pos/carts/${cartId}/checkout`,
    {
      ...(opts.customerPhone ? { customer: { phone: opts.customerPhone } } : {}),
      ...(opts.redeemPoints !== undefined ? { redeem_points: opts.redeemPoints } : {}),
      payments
    },
    { idempotencyKey: opts.idempotencyKey ?? randomUUID() }
  );
  assert.equal(
    checkoutRes.status,
    201,
    `POS checkout failed: HTTP ${checkoutRes.status} ${checkoutRes.rawText}`
  );
  return checkoutRes.data;
}

export async function checkoutStorefrontOrder(
  publicClient: ApiClient,
  opts: {
    slug: string;
    items: Array<{ variantId: string; qty: number }>;
    customerName?: string;
    customerPhone?: string;
    address?: string;
    zoneId?: string;
    payment?: 'cod';
    idempotencyKey?: string;
  }
): Promise<{ order: { id: string; number: string; totalPaisa: number; status: string; items: Array<{ id: string; variantId: string; qty: number }> }; trackUrl: string }> {
  const res = await publicClient.post<{
    order: { id: string; number: string; totalPaisa: number; status: string; items: Array<{ id: string; variantId: string; qty: number }> };
    trackUrl: string;
  }>(
    `/s/${opts.slug}/checkout`,
    {
      customer: {
        name: opts.customerName ?? 'Ayesha Test',
        phone: opts.customerPhone ?? uniquePhone('0321'),
        address: opts.address ?? '12-B Gulberg III, Lahore'
      },
      ...(opts.zoneId ? { zone_id: opts.zoneId } : {}),
      payment: opts.payment ?? 'cod',
      items: opts.items
    },
    { idempotencyKey: opts.idempotencyKey ?? randomUUID() }
  );
  assert.equal(
    res.status,
    201,
    `Storefront checkout failed for ${opts.slug}: HTTP ${res.status} ${res.rawText}`
  );
  return res.data;
}

/**
 * Walks a storefront COD order to 'delivered' so payment is recorded and
 * `paid_paisa > 0` (a prerequisite for the dispute-refund remedy, which
 * rejects unpaid orders with NOTHING_TO_REFUND). Storefront checkout creates
 * the order 'pending'; /fulfill only accepts 'processing', so the direct
 * transitions pending -> confirmed -> processing run first, then fulfill
 * (courier + tracking) -> shipped, then cod-delivered records the collection.
 * Mirrors tests/e2e/tier4/t4-storefront.spec.ts's delivery walk.
 */
export async function deliverStorefrontCodOrder(
  ownerClient: ApiClient,
  order: { id: string; totalPaisa: number },
  opts: { courier?: string; trackingNo?: string } = {}
): Promise<void> {
  for (const to of ['confirmed', 'processing'] as const) {
    const step = await ownerClient.post(`/orders/${order.id}/status`, { to });
    assert.equal(
      step.status,
      200,
      `order ${order.id} status -> ${to} failed: HTTP ${step.status} ${step.rawText}`
    );
  }
  const fulfill = await ownerClient.post(`/orders/${order.id}/fulfill`, {
    courier: opts.courier ?? 'tcs',
    tracking_no: opts.trackingNo ?? `E2E-${order.id.slice(0, 8)}`
  });
  assert.equal(
    fulfill.status,
    200,
    `order ${order.id} fulfill failed: HTTP ${fulfill.status} ${fulfill.rawText}`
  );
  const delivered = await ownerClient.post(`/orders/${order.id}/cod-delivered`, {
    cod_amount_paisa: order.totalPaisa
  });
  assert.equal(
    delivered.status,
    200,
    `order ${order.id} cod-delivered failed: HTTP ${delivered.status} ${delivered.rawText}`
  );
}

export interface StorefrontDisputeFixture {
  id: string;
  order_number: string;
  status: string;
}

/**
 * Files a public customer order dispute (POST /storefront/disputes). The order
 * is resolved by number + customer phone (the phone used at checkout), exactly
 * like the storefront tracking screen's "Report a problem" flow.
 */
export async function createStorefrontDispute(
  publicClient: ApiClient,
  opts: { slug: string; orderNumber: string; phone: string; reason?: string }
): Promise<StorefrontDisputeFixture> {
  const res = await publicClient.post<StorefrontDisputeFixture>('/storefront/disputes', {
    order_number: opts.orderNumber,
    reason: opts.reason ?? 'Item arrived damaged',
    phone: opts.phone,
    slug: opts.slug
  });
  assert.equal(
    res.status,
    201,
    `Storefront dispute create failed for order ${opts.orderNumber}: HTTP ${res.status} ${res.rawText}`
  );
  return res.data;
}

export interface StorefrontContentReportFixture {
  id: string;
  target_type: string;
  target_id: string;
  status: string;
}

/**
 * Files a public content report (POST /storefront/reports) for a shop (slug)
 * or product (id). Anonymous reporters are allowed, so no phone is required.
 */
export async function createStorefrontContentReport(
  publicClient: ApiClient,
  opts: { targetType: 'shop' | 'product'; targetId: string; reason?: string }
): Promise<StorefrontContentReportFixture> {
  const res = await publicClient.post<StorefrontContentReportFixture>('/storefront/reports', {
    target_type: opts.targetType,
    target_id: opts.targetId,
    reason: opts.reason ?? 'Misleading listing'
  });
  assert.equal(
    res.status,
    201,
    `Storefront content report create failed for ${opts.targetType}/${opts.targetId}: HTTP ${res.status} ${res.rawText}`
  );
  return res.data;
}
