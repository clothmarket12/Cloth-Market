// Tier-4 browser E2E: storefront happy path against real ephemeral servers.
//
// Prerequisites (handled by CI + global-setup):
//   - global-setup.ts boots an ephemeral Postgres DB, the API, and all three
//     web apps (tier4 triggers web servers) and writes E2E_STATE_FILE.
//   - Chromium is resolved via playwright.config.ts cache scan (or the
//     PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH override).
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { ApiClient } from '../harness/api-client.ts';
import { clearAdminLoginCache, loginAdmin } from '../harness/auth.ts';
import {
  checkoutStorefrontOrder,
  createApprovedShop,
  createProductWithVariant,
  createShippingZone,
  uniquePhone
} from '../fixtures/builders.ts';

test.setTimeout(240_000);

interface RuntimeState {
  apiUrl: string;
  superUrl: string;
  storeUrl: string;
}

function loadRuntimeState(): RuntimeState {
  const stateFile = process.env.E2E_STATE_FILE;
  if (!stateFile || !fs.existsSync(stateFile)) {
    throw new Error(`E2E state file missing (${stateFile}) — global-setup did not run.`);
  }
  return JSON.parse(fs.readFileSync(stateFile, 'utf8')) as RuntimeState;
}

test.describe('t4-storefront', () => {
  test('browse shop, add to cart, place COD order', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    // Provision an approved shop with one product and one shipping zone.
    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Browser Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 299000,
      stock: 5
    });
    await createShippingZone(shop.ownerClient, { city: 'Lahore' });

    try {
      const shopUrl = `${state.storeUrl}/s/${shop.slug}`;

      // First visit may trigger a Next.js dev compile; allow generous time.
      await page.goto(shopUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 1, name: shop.name })).toBeVisible({
        timeout: 60_000
      });
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible();
      await page.getByRole('button', { name: 'Add to cart' }).first().click();

      await page.goto(`${shopUrl}/checkout`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000
      });
      await page.getByLabel('Name').fill('Browser Tester');
      await page.getByLabel('Phone').fill(uniquePhone('0321'));
      await page.getByLabel('Delivery address').fill('12-B Gulberg III, Lahore');
      await page.getByRole('button', { name: /Place COD order/ }).click();

      await expect(page.getByRole('heading', { name: /Order placed/ })).toBeVisible({
        timeout: 30_000
      });
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('shop page is server-rendered (content + metadata without JavaScript)', async ({
    browser
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `SSR Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 199000,
      stock: 4
    });

    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(`${state.storeUrl}/s/${shop.slug}`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000
      });

      // SSR first paint: shop name, catalog, and per-shop <title> must be in
      // the HTML without any client-side JavaScript.
      await expect(page.getByRole('heading', { level: 1, name: shop.name })).toBeVisible({
        timeout: 60_000
      });
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible();
      await expect(page).toHaveTitle(`${shop.name} — ClothMarket`);
      // cms-006/cms-020: canonical + hreflang + og:image are in the no-JS HTML.
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        new RegExp(`/en/s/${shop.slug}$`)
      );
      await expect(page.locator('link[hreflang="ur"]')).toHaveAttribute(
        'href',
        new RegExp(`/ur/s/${shop.slug}$`)
      );
      expect(await page.locator('meta[property="og:image"]').count()).toBeGreaterThan(0);
    } finally {
      await context.close();
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('Urdu shop page renders RTL with localized html attributes (cms-020)', async ({
    browser
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });

    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(`${state.storeUrl}/ur/s/${shop.slug}`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000
      });
      const html = page.locator('html');
      await expect(html).toHaveAttribute('lang', 'ur');
      await expect(html).toHaveAttribute('dir', 'rtl');
      await expect(page.getByRole('heading', { level: 1, name: shop.name })).toBeVisible({
        timeout: 60_000
      });
    } finally {
      await context.close();
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('track/account are noindex and sitemap/robots reflect locale structure (cms-009/cms-020)', async ({
    page,
    request
  }) => {
    const state = loadRuntimeState();

    // /track and /account carry page-level noindex + localized titles.
    await page.goto(`${state.storeUrl}/track`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page).toHaveTitle(/Track your order/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

    await page.goto(`${state.storeUrl}/account`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page).toHaveTitle(/My account/);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

    // sitemap.xml: no /track entry, shops are locale-prefixed with hreflang.
    const sitemap = await (await request.get(`${state.storeUrl}/sitemap.xml`)).text();
    expect(sitemap).not.toContain('/track');
    expect(sitemap).toContain('hreflang="ur"');

    // robots.txt: no disallow on /account (page-level noindex instead).
    const robots = await (await request.get(`${state.storeUrl}/robots.txt`)).text();
    expect(robots).not.toContain('/account');
  });

  test('product page is server-rendered with metadata, JSON-LD, and 308 legacy redirect', async ({
    browser,
    page
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `PDP Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 259000,
      stock: 6
    });

    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const pdp = await context.newPage();
      const productUrl = `${state.storeUrl}/s/${shop.slug}/p/${product.id}`;
      await pdp.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });

      // SSR first paint without JavaScript: heading, per-product title, and OG.
      await expect(pdp.getByRole('heading', { level: 1, name: product.name })).toBeVisible({
        timeout: 60_000
      });
      await expect(pdp).toHaveTitle(`${product.name} — ${shop.name}`);
      const ogTitle = await pdp
        .locator('meta[property="og:title"]')
        .getAttribute('content');
      expect(ogTitle).toContain(product.name);

      // Product/Offer JSON-LD: PKR price (paise/100) and InStock availability.
      const ldScript = await pdp
        .locator('script[type="application/ld+json"]')
        .textContent();
      expect(ldScript).toBeTruthy();
      const ld = JSON.parse(ldScript!) as Record<string, unknown>;
      expect(ld['@type']).toBe('Product');
      const offers = ld.offers as Array<Record<string, unknown>>;
      expect(offers.length).toBe(1);
      expect(offers[0].price).toBe(2590);
      expect(offers[0].priceCurrency).toBe('PKR');
      expect(offers[0].availability).toBe('https://schema.org/InStock');

      // Legacy ?product= URLs permanently redirect (308 + Location header).
      const legacy = await pdp.request.get(
        `${state.storeUrl}/s/${shop.slug}?product=${product.id}`,
        { maxRedirects: 0 }
      );
      expect(legacy.status()).toBe(308);
      expect(legacy.headers()['location']).toContain(`/s/${shop.slug}/p/${product.id}`);
      await context.close();
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }

    // Browser-followed redirect lands on the product page.
    await page.goto(`${state.storeUrl}/s/${shop.slug}?product=${product.id}`, {
      waitUntil: 'domcontentloaded',
      timeout: 90_000
    });
    await expect(page.getByRole('heading', { level: 1, name: product.name })).toBeVisible({
      timeout: 60_000
    });
  });

  test('marketplace search deep link opens the dedicated product page', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Market Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 189000,
      stock: 3
    });

    try {
      await page.goto(`${state.storeUrl}/`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      const search = page.getByPlaceholder(/search/i).first();
      await search.fill(product.name);
      await search.press('Enter');
      // The marketplace result deep-links to /s/<slug>/p/<id> (cms-007); its
      // accessible name is the 'View on <shop>' label.
      const link = page.getByRole('link', { name: /View on/ }).first();
      await expect(link).toBeVisible({ timeout: 30_000 });
      const href = await link.getAttribute('href');
      expect(href).toContain(`/s/${shop.slug}/p/${product.id}`);
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('customer files an order dispute and content reports through the UI', async ({
    page
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Dispute Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 349000,
      stock: 5
    });
    const zone = await createShippingZone(shop.ownerClient, { city: 'Lahore' });
    const phone = uniquePhone('0322');
    const order = await checkoutStorefrontOrder(client, {
      slug: shop.slug,
      items: [{ variantId: product.variants[0].id, qty: 1 }],
      customerPhone: phone,
      zoneId: zone.id
    });

    try {
      // 1) Order dispute from the tracking screen (number + phone flow —
      //    the query params trigger the auto-track on first paint).
      const trackUrl =
        `${state.storeUrl}/track?number=${encodeURIComponent(order.order.number)}` +
        `&phone=${encodeURIComponent(phone)}&slug=${encodeURIComponent(shop.slug)}`;
      await page.goto(trackUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { name: 'Items' })).toBeVisible({ timeout: 60_000 });
      // cs-05: timeline renders in PKT, not the browser's local timezone.
      await expect(page.locator('ol.timeline span.muted').first()).toHaveText(
        /\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} (am|pm) PKT$/,
        { timeout: 30_000 }
      );
      await page.getByRole('button', { name: 'Report a problem' }).click();
      await page.getByLabel('What went wrong?').fill('Item arrived damaged');
      await page.getByRole('button', { name: 'Submit request' }).click();
      await expect(page.getByText(/Report submitted/)).toBeVisible({ timeout: 30_000 });

      // 2) Shop-level content report from the shop page hero.
      const shopUrl = `${state.storeUrl}/s/${shop.slug}`;
      await page.goto(shopUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 1, name: shop.name })).toBeVisible({
        timeout: 60_000
      });
      await page.getByRole('button', { name: 'Report this shop' }).click();
      await page.getByLabel(/What is wrong with/).fill('Misleading listing');
      await page.getByRole('button', { name: 'Submit request' }).click();
      await expect(
        page.locator('section.hero').getByText(/your report was submitted/)
      ).toBeVisible({ timeout: 30_000 });

      // 3) Product-level content report from a product card.
      await page.getByRole('button', { name: 'Report product' }).first().click();
      await page.getByLabel(/What is wrong with/).fill('Counterfeit item');
      await page.getByRole('button', { name: 'Submit request' }).click();
      await expect(
        page.locator('#product-' + product.id).getByText(/your report was submitted/)
      ).toBeVisible({ timeout: 30_000 });

      // All three submissions must land in the platform moderation queue
      // (GET /admin/reports defaults to all kinds).
      const list = await admin.client.get<{
        data: Array<{ kind: string; targetType: string; targetId: string; status: string }>;
      }>('/admin/reports');
      expect(list.status).toBe(200);
      const rows = list.data.data ?? [];
      expect(
        rows.find(
          (r) => r.kind === 'dispute' && r.targetId === order.order.number && r.status === 'open'
        )
      ).toBeTruthy();
      expect(
        rows.find((r) => r.kind === 'content' && r.targetType === 'shop' && r.targetId === shop.slug)
      ).toBeTruthy();
      expect(
        rows.find(
          (r) => r.kind === 'content' && r.targetType === 'product' && r.targetId === product.id
        )
      ).toBeTruthy();
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('checkout redeems loyalty points through the OTP-gated balance flow', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);
    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, { adminClient: admin.client, superUrl: state.superUrl });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Loyal Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 100000,
      stock: 5,
      taxClass: 'zero' // keeps the grand-total arithmetic clean (std adds 17%)
    });
    // chargePaisa 0 keeps the grand total exactly Rs 1,000 (5 points -> Rs 950).
    await createShippingZone(shop.ownerClient, { city: 'Lahore', chargePaisa: 0 });
    const phone = uniquePhone('0333');

    // Award 10 points: a POS sale of the Rs 1000 variant for this phone.
    // Review fix: ApiClient.post returns ParsedResponse — read .data.
    const cart = await shop.ownerClient.post('/pos/carts', { device_id: 't4-loyalty' });
    const cartId = (cart.data as { id: string }).id;
    await shop.ownerClient.post(`/pos/carts/${cartId}/items`, { variantId: product.variants[0].id, qty: 1 });
    await shop.ownerClient.post(`/pos/carts/${cartId}/customer`, { phone });
    await shop.ownerClient.post(
      `/pos/carts/${cartId}/checkout`,
      { payments: [{ method: 'cash', amountPaisa: 100000 }] },
      { idempotencyKey: crypto.randomUUID() }
    );

    try {
      const shopUrl = `${state.storeUrl}/s/${shop.slug}`;
      await page.goto(shopUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible({ timeout: 60_000 });
      await page.getByRole('button', { name: 'Add to cart' }).first().click();
      await page.goto(`${shopUrl}/checkout`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await page.getByLabel('Name').fill('Loyal Browser');
      await page.getByLabel('Phone').fill(phone);
      await page.getByLabel('Delivery address').fill('12-B Gulberg III, Lahore');

      // Loyalty: request OTP, read the dev code the page renders, verify,
      // redeem 5 points, expect the reduced grand total.
      await page.getByRole('button', { name: /Verify phone & check balance/ }).click();
      await expect(page.getByText(/dev code: \d{6}/)).toBeVisible({ timeout: 30_000 });
      const devCode = (await page.getByText(/dev code: \d{6}/).textContent())?.match(/\d{6}/)?.[0] ?? '';
      await page.getByPlaceholder('------').fill(devCode);
      await page.getByRole('button', { name: /Verify code/ }).click();
      await expect(page.getByText(/Available balance: 10 points/)).toBeVisible({ timeout: 30_000 });
      await page.getByLabel(/Points to redeem/).fill('5');
      // 5 points x Rs 1 = Rs 5 off the Rs 1,000 grand total (zero tax/shipping).
      // exact:true — the place-order button's name is 'Place COD order · Rs
      // 995.00', which also contains the total.
      await expect(page.getByText('Rs 995.00', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: /Place COD order/ }).click();
      await expect(page.getByRole('heading', { name: /Order placed/ })).toBeVisible({ timeout: 30_000 });
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('checkout totals (items + 17% tax + shipping)', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Tax Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 100000,
      stock: 5,
      taxClass: 'std' // 17% GST
    });
    // Single zone (auto-selected by the checkout) at Rs 150, no free-shipping floor.
    await createShippingZone(shop.ownerClient, { city: 'Lahore', chargePaisa: 15000 });

    try {
      const shopUrl = `${state.storeUrl}/s/${shop.slug}`;
      await page.goto(shopUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible({
        timeout: 60_000
      });
      await page.getByRole('button', { name: 'Add to cart' }).first().click();
      await page.goto(`${shopUrl}/checkout`, { waitUntil: 'domcontentloaded', timeout: 90_000 });

      // Rs 1,000 subtotal + 17% std GST (Rs 170) + Rs 150 shipping = Rs 1,320.00.
      await expect(page.getByText('Rs 1,320.00').first()).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByRole('button', { name: /Place COD order · Rs 1,320\.00/ })
      ).toBeVisible();
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('token-return flow', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `Token Return Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 249000,
      stock: 5
    });
    const zone = await createShippingZone(shop.ownerClient, { city: 'Lahore' });
    const phone = uniquePhone('0344');
    const order = await checkoutStorefrontOrder(client, {
      slug: shop.slug,
      items: [{ variantId: product.variants[0].id, qty: 1 }],
      customerPhone: phone,
      zoneId: zone.id
    });

    try {
      // Deliver the order so the 7-day return window opens. Storefront
      // checkout creates the order as 'pending', and /fulfill only accepts
      // 'processing' — walk the direct transitions first (pending -> confirmed
      // -> processing), mirroring the shop's confirmation flow.
      for (const to of ['confirmed', 'processing']) {
        const step = await shop.ownerClient.post(`/orders/${order.order.id}/status`, { to });
        expect(step.status).toBe(200);
      }
      const fulfill = await shop.ownerClient.post(`/orders/${order.order.id}/fulfill`, {
        courier: 'tcs',
        tracking_no: 'T4-TKR-1'
      });
      expect(fulfill.status).toBe(200);
      const delivered = await shop.ownerClient.post(`/orders/${order.order.id}/cod-delivered`, {
        cod_amount_paisa: order.order.totalPaisa
      });
      expect(delivered.status).toBe(200);

      // Token-authenticated track variant (cms-002): the checkout response
      // carries trackingToken and a customer-facing trackUrl (SYS3-WEB-004
      // repointed it to /track?t=<token>) — prefer the dedicated field.
      const token = order.trackUrl
        ? new URL(order.trackUrl, 'http://x').searchParams.get('t') ?? ''
        : '';
      const trackUrl =
        `${state.storeUrl}/track?t=${encodeURIComponent(token)}` +
        `&slug=${encodeURIComponent(shop.slug)}`;
      await page.goto(trackUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { name: 'Items' })).toBeVisible({ timeout: 60_000 });

      // Per-item return submitted through the token-scoped endpoint
      // (requestReturnByToken) — same UI flow as the dispute test.
      await page.getByRole('button', { name: 'Request return' }).click();
      await page.getByLabel('Reason').fill('Wrong size');
      await page.getByRole('button', { name: 'Submit request' }).click();
      await expect(page.getByText(/Return request submitted/)).toBeVisible({ timeout: 30_000 });

      // The shop sees the pending return (API-suite parity: /returns?status=pending).
      const list = await shop.ownerClient.get<{
        data: Array<{ id: string; order_number: string; status: string; reason: string }>;
      }>('/returns', { query: { status: 'pending' } });
      expect(list.status).toBe(200);
      const rows = list.data.data ?? [];
      expect(
        rows.find(
          (r) => r.order_number === order.order.number && r.status === 'pending' && r.reason === 'Wrong size'
        )
      ).toBeTruthy();
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('shop ?q= deep link seeds the filter client-side (cms-004)', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);
    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `QSeed Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 149000,
      stock: 3
    });
    try {
      // The unfiltered SSR page may already carry the heading (single-product
      // shop); the search box VALUE proves the client seeded ?q= and fetched
      // the filtered page after hydration.
      await page.goto(`${state.storeUrl}/s/${shop.slug}?q=${encodeURIComponent(product.name)}`, {
        waitUntil: 'domcontentloaded',
        timeout: 90_000
      });
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole('textbox', { name: /Filter products/ })).toHaveValue(product.name);
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('homepage is server-rendered (shop directory links without JavaScript)', async ({
    browser
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);
    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const context = await browser.newContext({
      javaScriptEnabled: false,
      // Next 16 dev honors the fetch-level revalidate=300 cache in
      // serverFetchShops; the harness readiness poll (and any earlier test
      // visiting /) primes that cache before this shop exists. A hard-refresh
      // request bypasses the dev fetch cache so the SSR directory reflects
      // the shop created moments ago (equivalent to Ctrl+Shift+R in a real
      // browser — the no-JS SSR contract under test is unchanged).
      extraHTTPHeaders: { 'Cache-Control': 'no-cache' }
    });
    try {
      const page = await context.newPage();
      await page.goto(`${state.storeUrl}/`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      // cms-008: the directory link must be present in the server HTML.
      // AUD-C3-016/C5-002: internal links are now locale-explicit (LocaleLink
      // emits /en/s/<slug>; the proxy rewrite remains only as the legacy
      // fallback for external/crawler URLs).
      await expect(page.locator(`a[href="/en/s/${shop.slug}"]`)).toBeVisible({ timeout: 60_000 });
      // cms-020: homepage canonical is the locale-prefixed /en.
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/en$/);
    } finally {
      await context.close();
      clearAdminLoginCache(state.apiUrl);
    }
  });
});
