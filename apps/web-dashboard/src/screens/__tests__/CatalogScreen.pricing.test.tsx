// qa-07 / adm-23 (6.52): CatalogScreen pricing money path — paisa→rupee
// conversion in the variant edit dialog (price / compare-at margin fields),
// the low-stock badge column, and server save errors on price edits.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import CatalogScreen from '../CatalogScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const PRODUCT = {
  id: 'p-1',
  name: 'Embroidered Kameez',
  description: '',
  brand: '',
  categoryId: null,
  taxClass: 'std',
  status: 'active',
  images: [],
  variants: [
    {
      id: 'v-1',
      sku: 'SKU-1',
      size: 'M',
      color: 'Red',
      pricePaisa: 150000,
      compareAtPaisa: 180000,
      stock: 1,
      lowStockThreshold: 2,
      barcode: ''
    }
  ]
};

const LOW_STOCK_PRODUCT = {
  ...PRODUCT,
  id: 'p-2',
  name: 'Low Lawn',
  variants: [
    {
      id: 'v-2',
      sku: 'SKU-2',
      size: 'L',
      color: 'Green',
      pricePaisa: 90000,
      compareAtPaisa: 0,
      stock: 1,
      lowStockThreshold: 3,
      barcode: ''
    }
  ]
};

const CATEGORY = { id: 'c-1', name: 'Unstitched Lawn', slug: 'unstitched-lawn', sortOrder: 0 };

const fetchMock = vi.fn();

function setOwnerToken(): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(
    JSON.stringify({
      tenant_id: '11111111-1111-4111-8111-111111111111',
      sub: 'owner-1',
      role: 'owner',
      exp: Math.floor(Date.now() / 1000) + 3600
    })
  )
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
}

function routeList(products: unknown[], impl?: (url: string, init?: RequestInit) => Promise<Response>) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/products?')) return jsonResponse(200, { data: products, meta: { page: 1, page_size: 20, total: products.length } });
    if (url.endsWith('/categories') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, [CATEGORY]);
    if (url.includes('/shop/settings')) return jsonResponse(200, {});
    if (impl) return impl(url, init);
    throw new Error('unexpected fetch: ' + url);
  });
}

function renderCatalog(): void {
  render(
    <I18nProvider>
      <CatalogScreen />
    </I18nProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  setOwnerToken();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

describe('CatalogScreen pricing (qa-07)', () => {
  it('converts paisa price and compare-at into rupee fields in the variant edit dialog', async () => {
    routeList([PRODUCT]);
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit variant SKU-1' }));
    const dialog = await screen.findByRole('dialog');
    // 150000 paisa → "1500"; 180000 compare-at paisa → "1800" (the margin pair).
    expect((within(dialog).getByLabelText('Price (Rs)') as HTMLInputElement).value).toBe('1500');
    expect((within(dialog).getByLabelText('Compare-at (Rs)') as HTMLInputElement).value).toBe('1800');
    // Changing the price persists paisa = rupees * 100.
    fireEvent.change(within(dialog).getByLabelText('Price (Rs)'), { target: { value: '2400' } });
    let patchBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/products/p-1/variants/v-1') && init?.method === 'PATCH') {
        patchBody = JSON.parse(String(init.body));
        return jsonResponse(200, { id: 'v-1', sku: 'SKU-1', pricePaisa: 240000 });
      }
      // The screen refetches /categories alongside /products — keep it an array.
      if (url.endsWith('/categories') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, [CATEGORY]);
      return jsonResponse(200, { data: [PRODUCT], meta: { page: 1, page_size: 20, total: 1 } });
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save variant/ }));
    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toMatchObject({ pricePaisa: 240000, compareAtPaisa: 180000 });
  });

  it('shows the low-stock badge count for variants at or below their threshold', async () => {
    routeList([PRODUCT, LOW_STOCK_PRODUCT]);
    renderCatalog();
    const kameezRow = (await screen.findByText('Embroidered Kameez')).closest('tr') as HTMLTableRowElement;
    const lowRow = screen.getByText('Low Lawn').closest('tr') as HTMLTableRowElement;
    // Embroidered Kameez: stock 1 ≤ threshold 2 → badge count "1". The row
    // also shows the stock cell "1", so scope the assertion to the badge.
    const kameezBadge = kameezRow.querySelector('span.badge.warn');
    expect(kameezBadge).toBeTruthy();
    expect(kameezBadge!.textContent).toBe('1');
    // Low Lawn: stock 1 ≤ threshold 3 → badge count "1" as well (its own row).
    const lowBadge = lowRow.querySelector('span.badge.warn');
    expect(lowBadge).toBeTruthy();
    expect(lowBadge!.textContent).toBe('1');
  });

  it('surfaces the server error when a variant price save fails', async () => {
    routeList([PRODUCT]);
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit variant SKU-1' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Price (Rs)'), { target: { value: '999' } });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/products/p-1/variants/v-1') && init?.method === 'PATCH') {
        return jsonResponse(409, { code: 'PRICE_CONFLICT', message: 'Price changed concurrently — reload and retry' });
      }
      // The screen refetches /categories alongside /products — keep it an array.
      if (url.endsWith('/categories') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, [CATEGORY]);
      return jsonResponse(200, { data: [PRODUCT], meta: { page: 1, page_size: 20, total: 1 } });
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save variant/ }));
    const alertEl = await screen.findByRole('alert');
    expect(alertEl.textContent).toContain('Price changed concurrently — reload and retry');
  });
});
