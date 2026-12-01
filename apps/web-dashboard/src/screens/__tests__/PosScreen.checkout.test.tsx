// dash-09: PosScreen atomic checkout — one POST /pos/checkout carrying items,
// discount, customer, redeem_points and the selected tender; discount clamp;
// PIN_REQUIRED retry reusing the same Idempotency-Key.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import PosScreen from '../PosScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Full success shape: every success path renders done.order.number / done.invoice.number.
const CHECKOUT_OK = {
  order: { id: 'o-1', number: 'ORD-1', status: 'confirmed', totalPaisa: 89000, paidPaisa: 89000 },
  invoice: { number: 'INV-1' },
  change_due_paisa: 11000
};

// taxClass 'zero' keeps the arithmetic clean (no GST on these vectors).
const PRODUCT = {
  id: 'p-1',
  name: 'Test Kurta',
  taxClass: 'zero',
  variants: [{ id: 'v1', sku: 'SKU-1', pricePaisa: 100000, stock: 5, lowStockThreshold: 0 }]
};

const fetchMock = vi.fn();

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
    if (url.includes('/pos/checkout')) return jsonResponse(201, CHECKOUT_OK);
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
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(screen.getByText('Test Kurta')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
}

function lastCheckoutCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/pos/checkout'));
  expect(call).toBeTruthy();
  return { url: String(call![0]), init: call![1] as RequestInit };
}

describe('PosScreen atomic checkout (dash-09)', () => {
  it('posts a single atomic /pos/checkout with items, discount, customer, redeem_points and the cash tender', async () => {
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '10' } });
    fireEvent.change(screen.getByPlaceholderText('Customer phone (optional)'), { target: { value: '03001234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check points' }));
    await screen.findByText(/Balance: 40 pts/);
    fireEvent.change(screen.getByLabelText('Redeem points'), { target: { value: '10' } });
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/pos/checkout'))).toBe(true));

    const { init } = lastCheckoutCall();
    // Exactly one checkout call; the open-cart chain is gone entirely.
    const checkoutCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/pos/checkout'));
    expect(checkoutCalls.length).toBe(1);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/pos/carts'))).toBe(false);

    const body = JSON.parse(String(init.body));
    expect(body.items).toEqual([{ variantId: 'v1', qty: 1 }]);
    expect(body.discount).toEqual({ type: 'percent', value: 10 });
    expect(body.customer).toEqual({ phone: '03001234567' });
    expect(body.redeem_points).toBe(10);
    // Cash carries the tendered amount: max(received, payable) = Rs 1,000.
    expect(body.payments).toEqual([{ method: 'cash', amountPaisa: 100000 }]);
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect('Idempotency-Key' in headers).toBe(true);
    expect((headers['Idempotency-Key'] as string).length).toBeGreaterThan(0);
    // The done screen renders (success shape is complete).
    expect(await screen.findByText(/Order: ORD-1 · Invoice: INV-1/)).toBeTruthy();
  });

  it('clamps a percent discount to 100 at the input and the total never goes negative', async () => {
    renderPos();
    await addProductToCart();
    const discountInput = screen.getByLabelText('Discount value') as HTMLInputElement;
    fireEvent.change(discountInput, { target: { value: '150' } });
    expect(discountInput.value).toBe('100');
    // taxClass zero @ Rs 1,000 with 100% off → payable Rs 0.00.
    expect(screen.getByRole('button', { name: /Charge Rs 0.00/ })).toBeTruthy();
  });

  it('SYS2-CON-002: rounds a fractional percent at parse time so preview and payload agree', async () => {
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '12.5' } });
    // The shared calculator (the preview total) uses the SAME rounded integer
    // the payload sends: 12.5% → 13% → Rs 130.00 off Rs 1,000.00.
    expect(screen.getByText(/Discount: −Rs 130\.00/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Charge Rs 870\.00/ })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/pos/checkout'))).toBe(true));
    const body = JSON.parse(String(lastCheckoutCall().init.body));
    // The server's DiscountDto is @IsInt(): a raw 12.5 would 400 here.
    expect(body.discount).toEqual({ type: 'percent', value: 13 });
  });

  it('SYS2-UX-005: the product variant selector has an accessible name', async () => {
    renderPos();
    await addProductToCart();
    expect(screen.getByLabelText('Product variant')).toBeTruthy();
  });

  it('cs-11: non-cash tenders are disabled (cash-only server contract); cash stays the default', async () => {
    renderPos();
    await addProductToCart();
    const select = screen.getByLabelText('Payment method') as HTMLSelectElement;
    expect(select.value).toBe('cash');
    const cardOption = within(select).getByRole('option', { name: 'Card' }) as HTMLOptionElement;
    const jazzOption = within(select).getByRole('option', { name: 'JazzCash' }) as HTMLOptionElement;
    const easyOption = within(select).getByRole('option', { name: 'Easypaisa' }) as HTMLOptionElement;
    expect(cardOption.disabled).toBe(true);
    expect(jazzOption.disabled).toBe(true);
    expect(easyOption.disabled).toBe(true);
    // The cash-only note explains the disabled options; the gateway-ref input
    // stays unreachable while the server contract is cash-only.
    expect(screen.getByText(/cash only/i)).toBeTruthy();
    expect(screen.queryByPlaceholderText('Gateway reference (optional)')).toBeNull();
    // The cash flow still charges normally.
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge Rs 1,000.00/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/pos/checkout'))).toBe(true));
    const { init } = lastCheckoutCall();
    const body = JSON.parse(String(init.body));
    expect(body.payments).toEqual([{ method: 'cash', amountPaisa: 100000 }]);
  });

  it('retries with an elevation token on PIN_REQUIRED and reuses the Idempotency-Key', async () => {
    // UX-005: PIN prompts prefill the signed-in user's phone (never a demo
    // number).
    localStorage.setItem(
      'cm-dashboard-user',
      JSON.stringify({
        id: 'owner-1',
        phone: '03001234567',
        name: 'Owner',
        email: null,
        locale: 'en',
        role: 'owner',
        tenant_id: 't-1',
        is_platform_admin: false,
        memberships: []
      })
    );
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/pin/verify')) {
        return jsonResponse(200, { elevation_token: 'elev-1' });
      }
      if (url.includes('/pos/checkout')) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (!headers['X-Elevation-Token']) return jsonResponse(403, { code: 'PIN_REQUIRED', message: 'Manager PIN required' });
        return jsonResponse(201, CHECKOUT_OK);
      }
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    // 50% discount is above the 20% default threshold → PIN_REQUIRED.
    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '50' } });
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    // AUD-C1-044: the PIN elevation now runs through PromptDialog (phone is
    // pre-filled from the session; the pin dialog follows once confirmed).
    const phonePrompt = (await screen.findByRole('textbox', {
      name: 'Manager phone for PIN verification:'
    })) as HTMLInputElement;
    expect(phonePrompt.value).toBe('03001234567');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Enter 4–6 digit Manager PIN:' }), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/Order: ORD-1 · Invoice: INV-1/)).toBeTruthy();
    const checkoutCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/pos/checkout'));
    expect(checkoutCalls.length).toBe(2);
    const firstHeaders = (checkoutCalls[0][1] as RequestInit).headers as Record<string, string>;
    const secondHeaders = (checkoutCalls[1][1] as RequestInit).headers as Record<string, string>;
    expect(firstHeaders['Idempotency-Key']).toBe(secondHeaders['Idempotency-Key']);
    expect(secondHeaders['X-Elevation-Token']).toBe('elev-1');
    const pinCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/auth/pin/verify'));
    expect(pinCalls.length).toBe(1);
    expect(JSON.parse(String((pinCalls[0][1] as RequestInit).body))).toMatchObject({
      phone: '03001234567',
      pin: '1234',
      purpose: 'pos_sensitive'
    });
  });

  it('dash-22: a TIMEOUT-coded checkout failure still triggers the idempotency probe', async () => {
    let probed = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/pos/checkout/idempotency/')) {
        probed = true;
        return jsonResponse(200, { status: 'not_completed', receipt: null });
      }
      if (url.includes('/pos/checkout')) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    await addProductToCart();
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: /Charge/ }));
    // The probe fired (a possibly-committed sale is checked) and the localized
    // timeout message surfaces instead of the raw English one.
    await waitFor(() => expect(probed).toBe(true));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Request timed out');
  });

  it('AUD-C1-037: a scoped support session disables checkout, void and counter return', async () => {
    // Override the owner JWT with a read-only support session token.
    localStorage.clear();
    const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const body = btoa(
      JSON.stringify({ tenant_id: 't-1', role: 'owner', scoped: true, exp: Math.floor(Date.now() / 1000) + 3600 })
    ).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
    // Lookup routes so the counter-return panel renders for the assertion.
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/invoices/')) {
        return jsonResponse(200, { id: 'inv-1', orderId: 'o-1', type: 'sale', number: 'INV-1', totalPaisa: 100000, voided: false });
      }
      if (url.includes('/orders/o-1')) {
        return jsonResponse(200, {
          id: 'o-1',
          number: 'ORD-1',
          items: [
            { variantId: 'v1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, name: 'Test Kurta', sku: 'SKU-1', returnedQty: 0 }
          ]
        });
      }
      if (url.includes('/products?search=')) return jsonResponse(200, { data: [PRODUCT] });
      return jsonResponse(200, {});
    });
    renderPos();
    expect(screen.getByText('Read-only support session — changes are disabled.')).toBeTruthy();

    await addProductToCart();
    // Cash covers the payable total, so ONLY the read-only gate keeps this disabled.
    fireEvent.change(screen.getByPlaceholderText('Cash received (Rs)'), { target: { value: '2000' } });
    expect((screen.getByRole('button', { name: /Charge/ }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Invoice number to void'), { target: { value: 'INV-1' } });
    expect((screen.getByRole('button', { name: 'Void Invoice' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Invoice number for return'), { target: { value: 'INV-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
    expect((await screen.findByRole('button', { name: 'Process Return' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
