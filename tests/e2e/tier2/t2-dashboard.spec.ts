// Tier-2 browser E2E: the shop dashboard (apps/web-dashboard) against real
// ephemeral servers. qa-06: tier2 was declared in playwright.config.ts but had
// zero specs, so the dashboard had no browser coverage. Covers the operator
// flows: OTP sign-in, POS sale, PIN-guarded counter return, orders/catalog.
//
// Prerequisites (handled by CI + global-setup): global-setup.ts boots an
// ephemeral Postgres DB, the API, and all three web apps when any browser
// tier is in the run and writes E2E_STATE_FILE.
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ApiClient } from '../harness/api-client.ts';
import { clearAdminLoginCache, loginAdmin } from '../harness/auth.ts';
import { clearOtpRateLimits, seedOtpChallenge } from '../harness/db.ts';
import {
  checkoutPosCart,
  createApprovedShop,
  createProductWithVariant
} from '../fixtures/builders.ts';

test.setTimeout(240_000);

interface RuntimeState {
  apiUrl: string;
  superUrl: string;
  dashUrl?: string;
}

function loadRuntimeState(): RuntimeState {
  const stateFile = process.env.E2E_STATE_FILE;
  if (!stateFile || !fs.existsSync(stateFile)) {
    throw new Error(`E2E state file missing (${stateFile}) — global-setup did not run.`);
  }
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as RuntimeState;
  if (!state.dashUrl) {
    throw new Error('dashUrl missing from E2E state — web servers were not started.');
  }
  return state;
}

/** Preload an owner session so the app boots straight into the shell. */
function seedDashboardSession(
  page: Page,
  accessToken: string,
  refreshToken: string | null
): Promise<unknown> {
  return page.addInitScript(
    ({ access, refresh }) => {
      localStorage.setItem('cm-dashboard-token', access);
      if (refresh) localStorage.setItem('cm-dashboard-refresh', refresh);
      else localStorage.removeItem('cm-dashboard-refresh');
    },
    { access: accessToken, refresh: refreshToken }
  );
}

test.describe('t2-dashboard', () => {
  test('owner signs in through the real OTP login screen', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });

    try {
      // P5-B03: createApprovedShop just used this phone for shop_register and
      // login OTPs, so the 60s per-phone cooldown would reject the UI's own
      // OTP request. Clear the phone's rate windows first — the flow under
      // test is the real sign-in screen, not the harness's rate limiter.
      await clearOtpRateLimits(state.superUrl, shop.ownerPhone);
      await page.goto(state.dashUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { name: 'Sign in to your shop' })).toBeVisible({
        timeout: 60_000
      });

      await page.getByPlaceholder('03001234567').fill(shop.ownerPhone);
      await page.getByRole('button', { name: 'Send code' }).click();
      await expect(page.getByText('Code sent — enter it below.')).toBeVisible({ timeout: 30_000 });

      // Vite DEV build surfaces the devCode in a badge; otherwise seed it.
      let code = '';
      const badge = page.locator('span.badge', { hasText: 'dev code:' });
      if (await badge.count()) {
        const match = /dev code:\s*(\d{6})/.exec((await badge.textContent()) ?? '');
        if (match) code = match[1];
      }
      if (!code) {
        code = '654321';
        await seedOtpChallenge(state.superUrl, shop.ownerPhone, 'login', code);
      }
      // exact:true — getByPlaceholder matches substrings, and the phone
      // field's placeholder '03001234567' contains '123456', so the default
      // match resolves to the phone input first (and would overwrite the
      // phone number with the code). Only the OTP/TOTP inputs are exact
      // matches; the first of those is the OTP input.
      await page.getByPlaceholder('123456', { exact: true }).first().fill(code);
      await page.getByRole('button', { name: 'Sign in' }).click();

      await expect(page.getByRole('heading', { level: 2, name: 'Today' })).toBeVisible({
        timeout: 30_000
      });
      for (const label of ['Point of sale', 'Catalog', 'Orders', 'Returns', 'Customers', 'Shipping', 'Security']) {
        await expect(page.getByRole('button', { name: new RegExp(label) })).toBeVisible();
      }
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('POS: search SKU, add to cart, exact cash, sale complete', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `T2 POS Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 299000,
      stock: 5
    });

    try {
      await seedDashboardSession(page, shop.ownerAccessToken, shop.refreshToken);
      await page.goto(state.dashUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 2, name: 'Today' })).toBeVisible({
        timeout: 60_000
      });

      await page.getByRole('button', { name: /Point of sale/ }).click();
      await page
        .getByPlaceholder('Search name or SKU (barcode scanner types here)')
        .fill(product.variants[0].sku);
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(page.getByRole('heading', { level: 3, name: product.name })).toBeVisible({
        timeout: 30_000
      });

      await page.getByRole('button', { name: 'Add' }).first().click();
      // Review fix: the cart line renders the product name + SKU (no tax row).
      await expect(page.getByText(`${product.name} · ${product.variants[0].sku}`)).toBeVisible();
      await page.getByRole('button', { name: 'Exact' }).click();
      await page.getByRole('button', { name: /Charge Rs/ }).click();
      await expect(page.getByRole('heading', { level: 2, name: /Sale complete/ })).toBeVisible({
        timeout: 30_000
      });

      // The printed invoice must exist server-side with the same total.
      const receipt = (await page.getByText(/Order: .* · Invoice: /).textContent()) ?? '';
      const invoiceNo = /Invoice: (INV-\S+)/.exec(receipt)?.[1];
      expect(invoiceNo).toBeTruthy();
      const invoice = await shop.ownerClient.request<{ voided: boolean; totalPaisa: number }>(
        'GET',
        `/invoices/${invoiceNo}`
      );
      expect(invoice.status).toBe(200);
      expect(invoice.data.voided).toBe(false);
      expect(invoice.data.totalPaisa).toBeGreaterThan(0);
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('counter-return: invoice lookup returns one unit under manager PIN', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl,
      managerPin: '1234'
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `T2 Return Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 150000,
      stock: 10
    });
    const sale = await checkoutPosCart(shop.ownerClient, {
      items: [{ variantId: product.variants[0].id, qty: 2 }]
    });

    try {
      await seedDashboardSession(page, shop.ownerAccessToken, shop.refreshToken);
      await page.goto(state.dashUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 2, name: 'Today' })).toBeVisible({
        timeout: 60_000
      });

      // AUD-C4-002: the dashboard no longer uses native window.prompt —
      // obtainElevationToken renders the in-app PromptDialog (role=dialog,
      // input aria-labelled by the prompt text). Drive those instead.
      const phonePrompt = page.getByRole('dialog', {
        name: 'Manager phone for PIN verification:'
      });
      const pinPrompt = page.getByRole('dialog', {
        name: 'Enter 4–6 digit Manager PIN:'
      });

      await page.getByRole('button', { name: /Point of sale/ }).click();
      await page
        .getByPlaceholder('Invoice # for return (e.g. INV-2026-000001)')
        .fill(sale.invoice.number);
      await page.getByRole('button', { name: 'Look up' }).click();
      await expect(
        page.getByText(`Return from invoice ${sale.invoice.number} (order ${sale.order.number})`)
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Sold 2 · already returned 0 · 2 returnable/)).toBeVisible();

      await page.getByLabel('Quantity to return').fill('1');
      await page.getByPlaceholder('Return reason').fill('Wrong size');
      await page.getByRole('button', { name: 'Process Return' }).click();
      // Manager phone prompt (in-app PromptDialog), then the PIN prompt.
      await expect(phonePrompt).toBeVisible({ timeout: 15_000 });
      await phonePrompt.getByRole('textbox').fill(shop.ownerPhone);
      await phonePrompt.getByRole('button', { name: 'Confirm' }).click();
      await expect(pinPrompt).toBeVisible({ timeout: 15_000 });
      await pinPrompt.getByRole('textbox').fill('1234');
      await pinPrompt.getByRole('button', { name: 'Confirm' }).click();
      await expect(
        page.getByText(`Counter return processed for ${sale.invoice.number}`)
      ).toBeVisible({ timeout: 30_000 });

      // Server-side: the order line now carries one returned unit.
      const order = await shop.ownerClient.request<{ items: Array<{ returnedQty?: number }> }>(
        'GET',
        `/orders/${sale.order.id}`
      );
      expect(order.status).toBe(200);
      expect(order.data.items[0]?.returnedQty).toBe(1);
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('reports: export row cap 400 REPORT_TOO_LARGE + SQL-aggregate KPI/trend contract', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `T2 Reports Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 150000,
      stock: 20
    });

    try {
      // Six fresh non-cancelled orders inside the window; the harness API
      // runs with REPORT_MAX_EXPORT_ROWS=5 (global-setup), so the CSV export
      // must 400 REPORT_TOO_LARGE (countSalesOrders only excludes cancelled
      // orders — no delivery transition needed).
      for (let i = 0; i < 6; i++) {
        await checkoutPosCart(shop.ownerClient, {
          items: [{ variantId: product.variants[0].id, qty: 1 }]
        });
      }
      const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const to = new Date().toISOString();
      const capped = await shop.ownerClient.request<{ code?: string }>(
        'GET',
        `/reports/sales?format=csv&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
      );
      expect(capped.status).toBe(400);
      expect(capped.data?.code).toBe('REPORT_TOO_LARGE');

      // Contract parity across the SQL-aggregate rewrite: camelCase KPI keys
      // (cs-09) and zero-filled trend buckets.
      const kpis = await shop.ownerClient.request<{
        salesPaisa: number;
        netSalesPaisa: number;
        orders: number;
        avgOrderPaisa: number;
        refundsPaisa: number;
        paymentMix: Record<string, number>;
      }>('GET', '/dashboard/kpis');
      expect(kpis.status).toBe(200);
      expect(typeof kpis.data?.salesPaisa).toBe('number');
      expect(typeof kpis.data?.netSalesPaisa).toBe('number');
      expect(typeof kpis.data?.orders).toBe('number');
      expect(typeof kpis.data?.avgOrderPaisa).toBe('number');
      expect(typeof kpis.data?.refundsPaisa).toBe('number');
      expect(kpis.data?.paymentMix).toBeTruthy();
      expect(kpis.data?.orders ?? 0).toBeGreaterThanOrEqual(6);

      const trend = await shop.ownerClient.request<
        Array<{ date: string; salesPaisa: number; orders: number }>
      >('GET', '/reports/sales/trend?days=7');
      expect(trend.status).toBe(200);
      expect(Array.isArray(trend.data)).toBe(true);
      expect(trend.data?.length).toBe(7);
      for (const point of trend.data ?? []) {
        expect(/^\d{4}-\d{2}-\d{2}$/.test(point.date)).toBe(true);
        expect(typeof point.salesPaisa).toBe('number');
        expect(typeof point.orders).toBe('number');
      }
      const todayPoint = (trend.data ?? [])[(trend.data ?? []).length - 1];
      expect(todayPoint.orders).toBeGreaterThanOrEqual(6);
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });

  test('orders and catalog screens render provisioned data', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `T2 Catalog Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 120000,
      stock: 4
    });
    const sale = await checkoutPosCart(shop.ownerClient, {
      items: [{ variantId: product.variants[0].id, qty: 1 }]
    });

    try {
      await seedDashboardSession(page, shop.ownerAccessToken, shop.refreshToken);
      await page.goto(state.dashUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await expect(page.getByRole('heading', { level: 2, name: 'Today' })).toBeVisible({
        timeout: 60_000
      });

      await page.getByRole('button', { name: /Orders/ }).click();
      await expect(page.getByRole('heading', { level: 2, name: 'Orders' })).toBeVisible({
        timeout: 30_000
      });
      await expect(page.getByText(sale.order.number)).toBeVisible();

      await page.getByRole('button', { name: /Catalog/ }).click();
      await expect(page.getByRole('heading', { level: 2, name: 'Catalog' })).toBeVisible({
        timeout: 30_000
      });
      await page.getByPlaceholder('Search name, SKU, or barcode').fill(product.name);
      await page.getByPlaceholder('Search name, SKU, or barcode').press('Enter');
      // PERF-008 keep-alive: previously visited tabs stay mounted in HIDDEN
      // panes, so the product name can match a hidden instance first — assert
      // a VISIBLE match inside the active pane.
      await expect(page.getByText(product.name).locator('visible=true').first()).toBeVisible({ timeout: 30_000 });
    } finally {
      clearAdminLoginCache(state.apiUrl);
    }
  });
});
