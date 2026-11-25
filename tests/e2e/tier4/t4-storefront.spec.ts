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
});
