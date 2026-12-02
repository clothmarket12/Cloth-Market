// qa-07 / adm-23 (6.52): PosScreen money-path rendering — cart totals from
// the shared calculateOrderTotals (subtotal / discount / tax / charge),
// change due, insufficient tender, server stock errors and API-failure
// states. Mocks at the fetch layer using the App.gate.test.tsx pattern.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import PosScreen from '../PosScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// taxClass 'std' (17% GST default) exercises the tax money line; the discount
// vectors below rely on the exact 1700 bps shared default.
const PRODUCT = {
  id: 'p-1',
  name: 'Embroidered Kurta',
  taxClass: 'std',
  variants: [{ id: 'v1', sku: 'SKU-1', pricePaisa: 100000, stock: 5, lowStockThreshold: 0 }]
};

const CHECKOUT_OK = {
  order: { id: 'o-1', number: 'ORD-1', status: 'confirmed', totalPaisa: 117000, paidPaisa: 117000 },
  invoice: { number: 'INV-1' },
  change_due_paisa: 3000
};

const fetchMock = vi.fn();

function setOwnerToken(): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(JSON.stringify({ tenant_id: 't-1', role: 'owner', exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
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

function renderPos(): void {
  render(
    <I18nProvider>
      <PosScreen />
    </I18nProvider>
  );
}

async function addProductToCart(): Promise<void> {
  fireEvent.change(screen.getByPlaceholderText(/Search name or SKU/), { target: { value: 'Kurta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(screen.getByText('Embroidered Kurta')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
}

describe('PosScreen money rendering (qa-07)', () => {
  it('renders subtotal, discount and tax lines from the shared calculator and prices the Charge button', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, {});
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    // 1 x Rs 1,000.00, no discount: subtotal Rs 1,000.00 + 17% GST Rs 170.00.
    expect(screen.getByText(/Subtotal: Rs 1,000\.00/)).toBeTruthy();
    expect(screen.getByText(/Tax \(17% GST\): \+Rs 170\.00/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Charge Rs 1,170\.00/ })).toBeTruthy();

    // 10% discount: −Rs 100.00, tax reassessed on the discounted net (Rs 153.00).
    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '10' } });
    expect(screen.getByText(/Discount: −Rs 100\.00/)).toBeTruthy();
    expect(screen.getByText(/Tax \(17% GST\): \+Rs 153\.00/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Charge Rs 1,053\.00/ })).toBeTruthy();
  });

  it('shows the change due when the cash tender exceeds the payable total', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, {});
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      if (url.includes('/pos/checkout')) return jsonResponse(201, CHECKOUT_OK);
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1200' } });
    // Payable Rs 1,170.00; tendered Rs 1,200.00 → Rs 30.00 back.
    expect(screen.getByText(/Change: Rs 30\.00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await screen.findByText(/Sale complete/);
    expect(screen.getByText(/Total: Rs 1,170\.00 · Change due: Rs 30\.00/)).toBeTruthy();
  });

  it('keeps the Charge button disabled while the cash tender is below the payable total', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, {});
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    // No jest-dom in this suite — disabled state asserted via plain DOM.
    const charge = screen.getByRole('button', { name: /Charge Rs 1,170\.00/ }) as HTMLButtonElement;
    expect(charge.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    expect(charge.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1170' } });
    expect(charge.disabled).toBe(false);
  });

  it('surfaces a 409 STOCK_INSUFFICIENT server error inline without completing the sale', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, {});
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      if (url.includes('/pos/checkout')) {
        return jsonResponse(409, { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock for SKU-1' });
      }
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1170' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    const stockAlert = await screen.findByRole('alert');
    expect(stockAlert.textContent).toContain('Not enough stock for SKU-1');
    expect(screen.queryByText(/Sale complete/)).toBeNull();
  });

  it('surfaces the localized network error after a failed checkout and a not-found idempotency probe', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, {});
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      if (url.includes('/pos/checkout/idempotency/')) return jsonResponse(200, { status: 'not_found', receipt: null });
      if (url.includes('/pos/checkout')) throw new TypeError('Network request failed');
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1170' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    const netAlert = await screen.findByRole('alert');
    expect(netAlert.textContent).toMatch(/Network error — check your connection/);
    const probes = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/pos/checkout/idempotency/'));
    expect(probes.length).toBeGreaterThan(0);
    expect(screen.queryByText(/Sale complete/)).toBeNull();
  });

  it('SYS-UX-014: names the tenant tax rate instead of a hardcoded 17%', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) return jsonResponse(200, { tax_classes: [{ code: 'std', rate_bps: 500 }] });
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    // 500 bps (5%) on Rs 1,000.00 → Rs 50.00 tax, not the old hardcoded 17%.
    expect(await screen.findByText(/Tax \(5% GST\): \+Rs 50\.00/)).toBeTruthy();
    expect(screen.queryByText(/17% GST/)).toBeNull();
    expect(screen.getByRole('button', { name: /Charge Rs 1,050\.00/ })).toBeTruthy();
  });

  it('SYS-UX-014: falls back to the neutral label when lines mix two non-zero rates', async () => {
    const LUXURY = {
      id: 'p-2',
      name: 'Silk Scarf',
      taxClass: 'luxury',
      variants: [{ id: 'v2', sku: 'SKU-2', pricePaisa: 100000, stock: 5, lowStockThreshold: 0 }]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/tax-classes')) {
        return jsonResponse(200, { tax_classes: [{ code: 'std', rate_bps: 1700 }, { code: 'luxury', rate_bps: 2500 }] });
      }
      if (url.includes('/products?search=Kurta')) return jsonResponse(200, { data: [PRODUCT] });
      if (url.includes('/products?search=Scarf')) return jsonResponse(200, { data: [LUXURY] });
      return jsonResponse(200, {});
    });
    renderPos();
    fireEvent.change(screen.getByPlaceholderText(/Search name or SKU/), { target: { value: 'Kurta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByText('Embroidered Kurta')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.change(screen.getByPlaceholderText(/Search name or SKU/), { target: { value: 'Scarf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByText('Silk Scarf')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    // 17% + 25% mix → no single rate to name; the neutral label must render.
    expect(await screen.findByText(/Tax \(GST\): \+Rs 420\.00/)).toBeTruthy();
    expect(screen.queryByText(/17% GST/)).toBeNull();
    expect(screen.queryByText(/25% GST/)).toBeNull();
  });
});
