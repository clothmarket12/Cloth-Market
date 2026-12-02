// dash-12: Catalog CRUD wiring — create payload completeness, product edit
// (PATCH /products/:id), variant edit (PATCH /products/:id/variants/:vid),
// archive (DELETE /products/:id), and category rename (PATCH /categories/:id).
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import CatalogScreen from '../CatalogScreen';

const PRODUCT = {
  id: 'p-1',
  name: 'Embroidered Kameez',
  description: 'Lawn fabric',
  brand: 'Kashmir',
  categoryId: 'c-1',
  taxClass: 'textile',
  status: 'active',
  images: ['https://example.com/a.jpg'],
  variants: [
    {
      id: 'v-1',
      sku: 'SKU-1',
      size: 'M',
      color: 'Red',
      pricePaisa: 150000,
      compareAtPaisa: 180000,
      stock: 4,
      lowStockThreshold: 2,
      barcode: '1111222233334'
    }
  ]
};

const CATEGORY = { id: 'c-1', name: 'Unstitched Lawn', slug: 'unstitched-lawn', sortOrder: 0 };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const fetchMock = vi.fn();

function makeJwt(payload: Record<string, unknown>, expOffsetMs: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const body = btoa(JSON.stringify({ ...payload, exp: Math.floor((Date.now() + expOffsetMs) / 1000) }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return header + '.' + body + '.sig';
}

/** Answer the mount-time GETs (list + categories), then delegate to the per-test impl. */
function routeList(impl?: (url: string, init?: RequestInit) => Promise<Response>) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/products?')) return jsonResponse(200, { data: [PRODUCT], meta: { page: 1, page_size: 20, total: 1 } });
    // dash-13 review fix: only the GET list is answered here — POST /categories
    // must fall through to the per-test impl (api() always passes a method).
    if (url.endsWith('/categories') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, [CATEGORY]);
    if (impl) return impl(url, init);
    throw new Error('unexpected fetch: ' + url);
  });
}

// cs-06: an owner token so the role-gated controls render (12 legacy tests
// render without a JWT — getSessionRole() would hide every control).
function setOwnerToken(scoped = false): void {
  localStorage.setItem(
    'cm-dashboard-token',
    makeJwt(
      {
        tenant_id: '11111111-1111-4111-8111-111111111111',
        sub: 'owner-1',
        role: 'owner',
        ...(scoped ? { scoped: true } : {})
      },
      60_000
    )
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  setOwnerToken();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
  window.history.replaceState({}, '', '/');
});

function renderCatalog(): void {
  render(
    <I18nProvider>
      <CatalogScreen />
    </I18nProvider>
  );
}

describe('CatalogScreen (dash-12)', () => {
  it('lists products and categories from the API', async () => {
    routeList();
    renderCatalog();
    expect(await screen.findByText('Embroidered Kameez')).toBeTruthy();
    // The category appears twice: the chip and the category-select option.
    expect(screen.getAllByText('Unstitched Lawn').length).toBeGreaterThan(0);
    expect(screen.getByText(/Rs 1,500\.00/)).toBeTruthy();
  });

  it('submits a complete create payload (description, compareAtPaisa, barcode)', async () => {
    let createBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.endsWith('/products') && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body));
        return jsonResponse(201, { id: 'p-new' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    // Await the initial list load so the busy flag clears before the
    // synchronous save click (a busy-disabled button would swallow it).
    await screen.findByText('Embroidered Kameez');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kurta' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Premium' } });
    fireEvent.change(screen.getByPlaceholderText('SKU'), { target: { value: 'NEW-SKU' } });
    fireEvent.change(screen.getByPlaceholderText('Price (Rs)'), { target: { value: '2500' } });
    fireEvent.change(screen.getByPlaceholderText('Compare-at (Rs)'), { target: { value: '3000' } });
    fireEvent.change(screen.getByPlaceholderText('Barcode (optional)'), { target: { value: '9998887776665' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save product' }));
    await waitFor(() => expect(createBody).not.toBeNull());
    expect(createBody).toMatchObject({
      name: 'Kurta',
      description: 'Premium',
      variants: [
        { sku: 'NEW-SKU', pricePaisa: 250000, compareAtPaisa: 300000, barcode: '9998887776665', stock: 0, lowStockThreshold: 0 }
      ]
    });
    expect(await screen.findByText('Product created')).toBeTruthy();
  });

  it('edits a product through PATCH /products/:id', async () => {
    let patchBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.includes('/products/p-1') && init?.method === 'PATCH') {
        patchBody = JSON.parse(String(init.body));
        return jsonResponse(200, { ...PRODUCT, name: 'Renamed Kameez' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Embroidered Kameez' }));
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Embroidered Kameez');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed Kameez' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({
      name: 'Renamed Kameez',
      description: 'Lawn fabric',
      brand: 'Kashmir',
      categoryId: 'c-1',
      images: ['https://example.com/a.jpg'],
      taxClass: 'textile',
      status: 'active'
    });
    expect(await screen.findByText('Product updated')).toBeTruthy();
  });

  it('edits a variant through PATCH /products/:id/variants/:vid', async () => {
    let patchBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.includes('/products/p-1/variants/v-1') && init?.method === 'PATCH') {
        patchBody = JSON.parse(String(init.body));
        return jsonResponse(200, { id: 'v-1', sku: 'SKU-1', pricePaisa: 250000 });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit variant SKU-1' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit variant SKU-1' });
    fireEvent.change(within(dialog).getByLabelText('Price (Rs)'), { target: { value: '2500' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save variant' }));
    await waitFor(() => expect(patchBody).not.toBeNull());
    expect(patchBody).toEqual({
      sku: 'SKU-1',
      size: 'M',
      color: 'Red',
      pricePaisa: 250000,
      compareAtPaisa: 180000,
      barcode: '1111222233334',
      lowStockThreshold: 2
    });
    expect(await screen.findByText('Variant SKU-1 updated')).toBeTruthy();
  });

  it('archives a product after confirmation (DELETE /products/:id)', async () => {
    let deleted = false;
    routeList(async (url, init) => {
      if (url.includes('/products/p-1') && init?.method === 'DELETE') {
        deleted = true;
        return jsonResponse(200, { archived: true });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    expect(screen.getByText(/Archiving hides the product/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive product' }));
    await waitFor(() => expect(deleted).toBe(true));
    expect(await screen.findByText('Product archived')).toBeTruthy();
  });

  it('cancelling the archive dialog does not DELETE', async () => {
    routeList(async () => {
      throw new Error('no mutation expected');
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Archiving hides the product/)).toBeNull();
  });

  it('renames a category through PATCH /categories/:id (Enter key)', async () => {
    let patchBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.includes('/categories/c-1') && init?.method === 'PATCH') {
        patchBody = JSON.parse(String(init.body));
        return jsonResponse(200, { ...CATEGORY, name: 'New Name' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Rename category' }));
    const input = screen.getByLabelText('Category name (e.g. Unstitched Lawn)');
    fireEvent.change(input, { target: { value: 'New Name' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(patchBody).toEqual({ name: 'New Name' }));
    expect(await screen.findByText('Category renamed')).toBeTruthy();
  });

  it('drops a non-numeric compareAt from the create payload (NaN guard)', async () => {
    let createBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.endsWith('/products') && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body));
        return jsonResponse(201, { id: 'p-new' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    await screen.findByText('Embroidered Kameez');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kurta' } });
    fireEvent.change(screen.getByPlaceholderText('SKU'), { target: { value: 'NEW-SKU' } });
    fireEvent.change(screen.getByPlaceholderText('Price (Rs)'), { target: { value: '2500' } });
    fireEvent.change(screen.getByPlaceholderText('Compare-at (Rs)'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save product' }));
    await waitFor(() => expect(createBody).not.toBeNull());
    // waitFor above guarantees the request fired; the closure-assigned var is
    // only narrowed to null by TS's control-flow analysis, so go through unknown.
    const variant = (createBody as unknown as { variants: Array<Record<string, unknown>> }).variants[0];
    expect('compareAtPaisa' in variant).toBe(false);
  });

  it('blocks saving a variant with an empty price (no silent zero)', async () => {
    routeList(async () => {
      throw new Error('no mutation expected');
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit variant SKU-1' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit variant SKU-1' });
    fireEvent.change(within(dialog).getByLabelText('Price (Rs)'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save variant' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Price is required.');
    const patches = fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH');
    expect(patches.length).toBe(0);
  });

  it('renders shop-configured tax classes in the product-form dropdown', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/shop/settings')) {
        return jsonResponse(200, { tax_classes: [{ code: 'luxury', rate_bps: 2500 }] });
      }
      if (url.includes('/categories')) return jsonResponse(200, []);
      if (url.includes('/products')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    const select = (await screen.findByLabelText(/Tax class/i)) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(1));
    expect(select.options[0].value).toBe('luxury');
    expect(select.options[0].text).toContain('25%');
  });

  it('falls back to the built-in trio when /shop/settings fails', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/shop/settings')) return jsonResponse(500, { message: 'down' });
      if (url.includes('/categories')) return jsonResponse(200, []);
      if (url.includes('/products')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    const select = (await screen.findByLabelText(/Tax class/i)) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['zero', 'textile', 'std']);
  });

  it('shows the API error when a PATCH fails', async () => {
    routeList(async (url, init) => {
      if (url.includes('/products/p-1') && init?.method === 'PATCH') {
        return jsonResponse(404, { code: 'NOT_FOUND', message: 'Product not found' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Embroidered Kameez' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Product not found')).toBeTruthy();
  });

  it('creates a category with only the name (no discarded slug field)', async () => {
    let createBody: Record<string, unknown> | null = null;
    routeList(async (url, init) => {
      if (url.endsWith('/categories') && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body));
        return jsonResponse(201, { id: 'c-2', name: 'Kids', slug: 'kids' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    await screen.findByText('Embroidered Kameez');
    expect(screen.queryByPlaceholderText('Slug (optional)')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Category name (e.g. Unstitched Lawn)'), { target: { value: 'Kids' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(createBody).not.toBeNull());
    expect(createBody).toEqual({ name: 'Kids' });
  });

  it('pages products with a truthful meta.total count', async () => {
    const SECOND = { ...PRODUCT, id: 'p-2', name: 'Second Kameez' };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/categories')) return jsonResponse(200, []);
      if (url.includes('/products?')) {
        const isPage2 = url.includes('page=2');
        return jsonResponse(200, {
          data: isPage2 ? [SECOND] : [PRODUCT],
          meta: { page: isPage2 ? 2 : 1, page_size: 20, total: 25 }
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    expect(await screen.findByText('Page 1 of 2 · 25 products')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Second Kameez')).toBeTruthy();
    expect(await screen.findByText('Page 2 of 2 · 25 products')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    const productCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/products?'));
    expect(String(productCalls[1][0])).toContain('page=2');
    expect(String(productCalls[1][0])).toContain('page_size=20');
  });

  it('cs-06: a manager token hides Add category, the create form and Save product', async () => {
    localStorage.setItem(
      'cm-dashboard-token',
      makeJwt({ tenant_id: '11111111-1111-4111-8111-111111111111', sub: 'm-1', role: 'manager' }, 60_000)
    );
    routeList();
    renderCatalog();
    expect(await screen.findByText('Embroidered Kameez')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save product' })).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
    // Status renders as a static badge, not a mutating select.
    expect(screen.queryAllByRole('combobox').some((s) => (s as HTMLSelectElement).value === 'active')).toBe(false);
  });

  it('cs-06: a scoped owner token shows the read-only banner and hides Save product', async () => {
    setOwnerToken(true);
    routeList();
    renderCatalog();
    expect(await screen.findByText('Embroidered Kameez')).toBeTruthy();
    expect(screen.getByText('Read-only support session — changes are disabled.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save product' })).toBeNull();
  });

  it('6.6: seeds the low-stock filter from ?low=1 and hides well-stocked rows', async () => {
    // A low variant is one at/below its threshold (stock 2 <= threshold 5);
    // the other product sits far above its threshold.
    const LOW = {
      ...PRODUCT,
      variants: [{ ...PRODUCT.variants[0], stock: 2, lowStockThreshold: 5 }]
    };
    const WELL_STOCKED = {
      ...PRODUCT,
      id: 'p-2',
      name: 'Well Stocked Kurta',
      variants: [{ ...PRODUCT.variants[0], id: 'v-2', sku: 'SKU-2', stock: 50, lowStockThreshold: 5 }]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/products?')) {
        return jsonResponse(200, { data: [LOW, WELL_STOCKED], meta: { page: 1, page_size: 20, total: 2 } });
      }
      if (url.includes('/categories')) return jsonResponse(200, [CATEGORY]);
      throw new Error('unexpected fetch: ' + url);
    });
    window.history.replaceState({}, '', '?low=1');
    renderCatalog();
    expect(await screen.findByText('Embroidered Kameez')).toBeTruthy();
    expect(screen.queryByText('Well Stocked Kurta')).toBeNull();
    const toggle = screen.getByRole('checkbox', { name: 'Low stock only' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    // The hidden-row hint does not show while at least one row is visible.
    expect(screen.queryByText(/No low-stock products on this page/)).toBeNull();
  });

  it('6.6: the low-stock toggle filters the list and shows the empty hint', async () => {
    const WELL_STOCKED = {
      ...PRODUCT,
      id: 'p-2',
      name: 'Well Stocked Kurta',
      variants: [{ ...PRODUCT.variants[0], id: 'v-2', sku: 'SKU-2', stock: 50, lowStockThreshold: 5 }]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/products?')) {
        return jsonResponse(200, { data: [WELL_STOCKED], meta: { page: 1, page_size: 20, total: 1 } });
      }
      if (url.includes('/categories')) return jsonResponse(200, [CATEGORY]);
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    expect(await screen.findByText('Well Stocked Kurta')).toBeTruthy();
    const toggle = screen.getByRole('checkbox', { name: 'Low stock only' }) as HTMLInputElement;
    fireEvent.click(toggle);
    expect(screen.queryByText('Well Stocked Kurta')).toBeNull();
    expect(screen.getByText(/No low-stock products on this page/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(await screen.findByText('Well Stocked Kurta')).toBeTruthy();
  });

  it('AUD-C3-014: sends a stable Idempotency-Key with the stock-adjust POST', async () => {
    const adjustHeaders: Record<string, string>[] = [];
    routeList(async (url, init) => {
      if (url.includes('/products/p-1/variants/v-1/stock/adjust')) {
        adjustHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return jsonResponse(200, { stock: 5 });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    await screen.findByText('Embroidered Kameez');
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 stock of SKU-1' }));
    await waitFor(() => expect(adjustHeaders.length).toBe(1));
    // The server's 'adjust:' replay namespace only engages when the header is
    // present; without it a lost response can double-apply the delta.
    const key = adjustHeaders[0]['Idempotency-Key'];
    expect(typeof key).toBe('string');
    expect((key as string).length).toBeGreaterThan(0);
  });

  it('AUD-C3-014: reuses the same Idempotency-Key across re-clicks after a lost response', async () => {
    const adjustHeaders: Record<string, string>[] = [];
    let failFirst = true;
    routeList(async (url, init) => {
      if (url.includes('/products/p-1/variants/v-1/stock/adjust')) {
        adjustHeaders.push((init?.headers ?? {}) as Record<string, string>);
        if (failFirst) {
          // A lost response: the server may have committed, but the client sees
          // a network failure and must NOT mint a fresh key on the re-click.
          failFirst = false;
          throw new TypeError('Network request failed');
        }
        return jsonResponse(200, { stock: 5 });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    await screen.findByText('Embroidered Kameez');
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 stock of SKU-1' }));
    // The first attempt surfaces the network error and keeps its key.
    await screen.findByRole('alert');
    // A re-click is the SAME logical adjustment — it must reuse the same key so
    // the server replays instead of double-applying.
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 stock of SKU-1' }));
    await waitFor(() => expect(adjustHeaders.length).toBe(2));
    const firstKey = adjustHeaders[0]['Idempotency-Key'];
    expect(typeof firstKey).toBe('string');
    expect((firstKey as string).length).toBeGreaterThan(0);
    expect(adjustHeaders[1]['Idempotency-Key']).toBe(firstKey);
  });

  it('dash-14: removes a category only after confirmation (DELETE /categories/:id)', async () => {
    let deleted = false;
    routeList(async (url, init) => {
      if (url.includes('/categories/c-1') && init?.method === 'DELETE') {
        deleted = true;
        return jsonResponse(200, { removed: true });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove category' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove category?' });
    expect(dialog.textContent).toContain('Unstitched Lawn');
    // Cancel sends no DELETE.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleted).toBe(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Confirm sends the DELETE and closes the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Remove category' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove category' }));
    await waitFor(() => expect(deleted).toBe(true));
    expect(await screen.findByText('Category removed')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
