// loy-04: PosScreen loyalty redemption — balance lookup, payable total,
// redeem_points payload, client cap, and the customer-phone gate.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import PosScreen from '../PosScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const fetchMock = vi.fn();

// taxClass 'zero' keeps the arithmetic clean (review fix: std adds 17% tax).
const PRODUCT = {
  id: 'p-1',
  name: 'Test Kurta',
  taxClass: 'zero',
  variants: [{ id: 'v1', sku: 'SKU-1', pricePaisa: 100000, stock: 5, lowStockThreshold: 0 }]
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  localStorage.setItem(
    'cm-dashboard-token',
    (() => {
      const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
        .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      const body = btoa(JSON.stringify({ tenant_id: 't-1', role: 'owner', exp: Math.floor(Date.now() / 1000) + 3600 }))
        .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      return header + '.' + body + '.sig';
    })()
  );
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/loyalty?phone=')) return jsonResponse(200, { phone: '03001234567', balance: 40, history: [] });
    if (url.includes('/pos/carts/') && url.includes('/checkout')) {
      return jsonResponse(201, {
        order: { id: 'o-1', number: 'ORD-1', status: 'confirmed', totalPaisa: 100000, paidPaisa: 100000 },
        invoice: { number: 'INV-1' },
        change_due_paisa: 0
      });
    }
    if (url.includes('/pos/carts/') && url.includes('/items')) return jsonResponse(201, {});
    if (url.includes('/pos/carts/') && url.includes('/customer')) return jsonResponse(200, {});
    if (url.includes('/pos/carts')) return jsonResponse(201, { id: 'c1' });
    if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
    return jsonResponse(200, {});
  });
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
  fireEvent.change(screen.getByPlaceholderText(/Search name or SKU/), { target: { value: 'Test Kurta' } });
  // Search fires on the Search button (or Enter), not on change.
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(screen.getByText('Test Kurta')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
}

describe('PosScreen loyalty redemption (loy-04)', () => {
  it('redeem input is disabled until a customer phone is entered', () => {
    renderPos();
    const input = screen.getByLabelText('Redeem points') as HTMLInputElement;
    expect(input.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    expect((screen.getByLabelText('Redeem points') as HTMLInputElement).disabled).toBe(false);
  });

  it('shows the balance and a payable total after Check points', async () => {
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check points' }));
    expect(await screen.findByText(/Balance: 40 pts/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Redeem points'), { target: { value: '10' } });
    expect(screen.getByText(/Points: −Rs 10.00/)).toBeTruthy();
    // taxClass zero → total Rs 1,000.00 − Rs 10.00 = Rs 990.00.
    expect(screen.getByRole('button', { name: /Charge Rs 990.00/ })).toBeTruthy();
  });

  it('posts redeem_points and the payable amount at checkout', async () => {
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check points' }));
    await screen.findByText(/Balance: 40 pts/);
    fireEvent.change(screen.getByLabelText('Redeem points'), { target: { value: '10' } });
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/checkout'));
      expect(call).toBeTruthy();
      const body = JSON.parse(String((call![1] as RequestInit).body));
      expect(body.redeem_points).toBe(10);
      // The cashier tendered Rs 1,000 — the payment line carries max(received, payable).
      expect(body.payments[0].amountPaisa).toBe(100000);
    });
  });

  it('omits redeem_points when no points entered', async () => {
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/checkout'));
      expect(call).toBeTruthy();
      const body = JSON.parse(String((call![1] as RequestInit).body));
      expect('redeem_points' in body).toBe(false);
    });
  });

  it('client caps at the order total (excess points not sent)', async () => {
    // Rs 1 order: only 1 point can apply.
    const cheapProduct = {
      ...PRODUCT,
      id: 'p-2',
      variants: [{ ...PRODUCT.variants[0], pricePaisa: 100, sku: 'SKU-2' }]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [cheapProduct] });
      if (url.includes('/loyalty?phone=')) return jsonResponse(200, { balance: 99 });
      if (url.includes('/pos/carts/') && url.includes('/checkout')) {
        return jsonResponse(201, {
          order: { id: 'o-1', number: 'ORD-1', status: 'confirmed', totalPaisa: 0, paidPaisa: 0 },
          invoice: { number: 'INV-1' },
          change_due_paisa: 0
        });
      }
      if (url.includes('/pos/carts/') && url.includes('/items')) return jsonResponse(201, {});
      if (url.includes('/pos/carts/') && url.includes('/customer')) return jsonResponse(200, {});
      if (url.includes('/pos/carts')) return jsonResponse(201, { id: 'c1' });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check points' }));
    await screen.findByText(/Balance: 99 pts/);
    fireEvent.change(screen.getByLabelText('Redeem points'), { target: { value: '99' } });
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/checkout'));
      expect(call).toBeTruthy();
      const body = JSON.parse(String((call![1] as RequestInit).body));
      expect(body.redeem_points).toBe(1);
      expect(body.payments[0].amountPaisa).toBe(0);
    });
  });

  it('clearing the customer phone disables and resets the redeem input', () => {
    renderPos();
    const phoneInput = screen.getByPlaceholderText('Customer phone (optional)');
    fireEvent.change(phoneInput, { target: { value: '03001234567' } });
    const redeemInput = screen.getByLabelText('Redeem points') as HTMLInputElement;
    expect(redeemInput.disabled).toBe(false);
    fireEvent.change(redeemInput, { target: { value: '5' } });
    expect(redeemInput.value).toBe('5');
    // The phone belongs to the previous balance — clearing it resets points.
    fireEvent.change(phoneInput, { target: { value: '' } });
    expect((screen.getByLabelText('Redeem points') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Redeem points') as HTMLInputElement).value).toBe('');
  });
});
