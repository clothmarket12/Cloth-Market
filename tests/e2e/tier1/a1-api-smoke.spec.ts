// Tier-1 API smoke through the ephemeral harness servers (no web servers).
// Proves the API + DB wiring end-to-end from the browser-tier CI project:
// health, admin login (seeded OTP), shop approval, public shop/catalog reads.
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { ApiClient } from '../harness/api-client.ts';
import { clearAdminLoginCache, loginAdmin } from '../harness/auth.ts';
import { createApprovedShop, createProductWithVariant } from '../fixtures/builders.ts';

interface RuntimeState {
  apiUrl: string;
  superUrl: string;
}

function loadRuntimeState(): RuntimeState {
  const stateFile = process.env.E2E_STATE_FILE;
  if (!stateFile || !fs.existsSync(stateFile)) {
    throw new Error(`E2E state file missing (${stateFile}) — global-setup did not run.`);
  }
  return JSON.parse(fs.readFileSync(stateFile, 'utf8')) as RuntimeState;
}

test.describe('t1-api-smoke', () => {
  test('health, admin login, approved shop, public catalog', async ({ request }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    // Health endpoint must be green with the database reachable.
    const health = await request.get(`${state.apiUrl}/health`);
    expect(health.status()).toBe(200);
    const healthBody = (await health.json()) as { status: string; db: string };
    expect(healthBody.status).toBe('ok');
    expect(healthBody.db).toBe('ok');

    // Admin OTP login (challenge seeded via superuser, like CI e2e).
    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    expect(admin.accessToken.length).toBeGreaterThan(20);

    // Approve a shop and seed a product through the owner's Bearer token.
    const shop = await createApprovedShop(client, {
      adminClient: admin.client,
      superUrl: state.superUrl
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      name: `T1 Kurta ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 250000,
      stock: 3
    });

    // Public storefront reads return the provisioned shop and product.
    const shopRes = await request.get(`${state.apiUrl}/s/${shop.slug}`);
    expect(shopRes.status()).toBe(200);
    const shopBody = (await shopRes.json()) as { name: string };
    expect(shopBody.name).toBe(shop.name);

    const productsRes = await request.get(`${state.apiUrl}/s/${shop.slug}/products`);
    expect(productsRes.status()).toBe(200);
    const productsBody = (await productsRes.json()) as { data: Array<{ name: string }> };
    expect(productsBody.data.some((p) => p.name === product.name)).toBe(true);

    // PERF-021: slimmed fetch keeps the JSON contract (variant barcode
    // present) and OFFSET pages are disjoint under the (createdAt DESC,
    // id DESC) order.
    const barcode = `B${Date.now().toString(36).toUpperCase()}`;
    const second = await createProductWithVariant(shop.ownerClient, {
      name: `T1 Shirt ${Date.now().toString(36).toUpperCase()}`,
      pricePaisa: 90000,
      stock: 1,
      barcode
    });
    const paged = await request.get(`${state.apiUrl}/s/${shop.slug}/products?page_size=1`);
    expect(paged.status()).toBe(200);
    const pagedBody = (await paged.json()) as { data: Array<{ id: string }>; meta: { total: number } };
    expect(pagedBody.meta.total).toBeGreaterThanOrEqual(2);
    const page2 = await request.get(`${state.apiUrl}/s/${shop.slug}/products?page_size=1&page=2`);
    expect(page2.status()).toBe(200);
    const page2Body = (await page2.json()) as { data: Array<{ id: string }> };
    expect(page2Body.data.map((p) => p.id)).not.toContain(pagedBody.data[0].id);
    const bySearch = await request.get(`${state.apiUrl}/s/${shop.slug}/products?q=${encodeURIComponent(second.name)}`);
    const bySearchBody = (await bySearch.json()) as { data: Array<{ variants: Array<{ barcode?: string }> }> };
    expect(bySearchBody.data.some((p) => p.variants[0]?.barcode === barcode)).toBe(true);

    // Marketplace discovery also exposes the approved shop.
    const marketRes = await request.get(`${state.apiUrl}/marketplace/search?q=${encodeURIComponent(shop.slug)}`);
    expect(marketRes.status()).toBe(200);

    clearAdminLoginCache(state.apiUrl);
  });
});
