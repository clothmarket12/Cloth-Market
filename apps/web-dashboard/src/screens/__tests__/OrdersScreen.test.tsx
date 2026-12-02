// dash-10: order detail drawer + search/date filters.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import OrdersScreen from '../OrdersScreen';

const ORDER_ID = 'ord-1';
const ORDER = {
  id: ORDER_ID,
  number: 'ORD-2026-000123',
  status: 'processing',
  totalPaisa: 340000,
  paidPaisa: 0,
  codFlag: true,
  source: 'storefront',
  createdAt: '2026-11-27T08:00:00.000Z'
};
const DETAIL = {
  ...ORDER,
  customerSnapshot: { name: 'Ayesha', phone: '03001234567', address: 'House 12, Lahore' },
  subtotalPaisa: 300000,
  discountPaisa: 0,
  taxPaisa: 20000,
  shippingPaisa: 20000,
  payments: [{ method: 'cash', amountPaisa: 0 }],
  items: [
    {
      variantId: 'v1',
      name: 'Embroidered Kurta',
      sku: 'KURTA-001',
      qty: 2,
      unitPricePaisa: 150000,
      discountPaisa: 0,
      taxPaisa: 20000,
      status: 'reserved',
      returnedQty: 0
    }
  ],
  timeline: [
    { status: 'pending', at: '2026-11-27T08:00:00.000Z', by: 'customer' },
    { status: 'confirmed', at: '2026-11-27T08:05:00.000Z', by: 'owner-1' }
  ],
  trackingNo: 'TCS-9876'
};
const INVOICE = {
  id: 'inv-1',
  orderId: ORDER_ID,
  type: 'sale',
  number: 'INV-2026-000099',
  totalPaisa: 340000,
  voided: false,
  createdAt: '2026-11-27T08:00:00.000Z'
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn();

// AUD-C1-037: mutation buttons are gated on getSessionRole(), so give the
// suite a real owner JWT (the scoped/staff cases override it per test).
function setRoleToken(role = 'owner', scoped = false): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(
    JSON.stringify({
      tenant_id: 't-1',
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...(scoped ? { scoped: true } : {})
    })
  ).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('open', vi.fn(() => ({ location: { href: '' }, closed: false })));
  // jsdom has no createObjectURL/revokeObjectURL — add them to the real URL class.
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:mock'), revokeObjectURL: vi.fn() });
  localStorage.clear();
  setRoleToken();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function mockFetchRoutes(): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/orders/' + ORDER_ID + '/invoice')) return jsonResponse(200, INVOICE);
    if (url.includes('/orders/' + ORDER_ID)) return jsonResponse(200, DETAIL);
    if (url.includes('/orders?')) return jsonResponse(200, { data: [ORDER], meta: { total: 1 } });
    if (url.includes('/pdf')) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' }
      });
    }
    return jsonResponse(200, {});
  });
}

function renderScreen(): void {
  render(
    <I18nProvider>
      <OrdersScreen />
    </I18nProvider>
  );
}

/**
 * AUD-C1-044: the courier + tracking entry now runs through the in-app
 * PromptDialog (PromptDialog title = prompt text, input aria-label = title).
 */
async function completeFulfillDialogs(tracking = 'M-1'): Promise<void> {
  const courier = await screen.findByRole('textbox', { name: 'Courier (tcs / leopard / self):' });
  expect((courier as HTMLInputElement).value).toBe('tcs');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  const trackingInput = await screen.findByRole('textbox', { name: 'Tracking number:' });
  fireEvent.change(trackingInput, { target: { value: tracking } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
}

describe('OrdersScreen (dash-10)', () => {
  it('lists orders and opens the detail drawer on View', async () => {
    mockFetchRoutes();
    renderScreen();
    expect(await screen.findByText('ORD-2026-000123')).toBeTruthy();
    // UX-012: the raw API enum is shown through the localized label helper.
    expect(screen.getByText('Online store')).toBeTruthy();
    expect(screen.queryByText('storefront')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText('Ayesha')).toBeTruthy();
    expect(screen.getByText('03001234567')).toBeTruthy();
    expect(screen.getByText('House 12, Lahore')).toBeTruthy();
    expect(screen.getByText('Embroidered Kurta')).toBeTruthy();
    expect(screen.getByText('TCS-9876')).toBeTruthy();
    // Payment method 'cash' renders as its EN/UR label, not the raw code.
    expect(screen.getByText('Cash')).toBeTruthy();
    expect(screen.queryByText('cash')).toBeNull();
    // dash-10: scope to the drawer — the status-filter <select> behind it
    // also renders a 'Pending' <option>, so an unscoped query is ambiguous.
    expect(within(screen.getByRole('dialog')).getByText('Pending', { exact: false })).toBeTruthy(); // timeline
  });

  it('SYS3-XSYS-002: renders the refunded status through the localized label, never the raw token', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders?')) {
        return jsonResponse(200, {
          data: [
            { ...ORDER, id: 'ord-2', number: 'ORD-2026-000124', status: 'refunded' },
            ORDER
          ],
          meta: { total: 2 }
        });
      }
      if (url.includes('/orders/')) return jsonResponse(200, DETAIL);
      return jsonResponse(200, {});
    });
    renderScreen();
    expect(await screen.findByText('ORD-2026-000124')).toBeTruthy();
    // SYS4-DSH-003: 'refunded' now also appears as a status-filter option, so
    // the row badge and the filter <option> both render 'Refunded'.
    expect(screen.getAllByText('Refunded').length).toBeGreaterThan(0);
    expect(screen.queryByText('refunded')).toBeNull();
  });

  it('re-reads the order by id when the drawer opens', async () => {
    mockFetchRoutes();
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(calls.some((u) => u.endsWith('/orders/' + ORDER_ID))).toBe(true);
    });
  });

  it('prints the invoice via the authenticated blob endpoint', async () => {
    mockFetchRoutes();
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    const printBtn = await screen.findByRole('button', { name: 'Print invoice' });
    // dash-10 review fix: the invoice lookup also fires when the drawer
    // opens — count PDF calls from BEFORE the click so the assertion pins
    // the print action itself, not the drawer-open lookup.
    const pdfCallsBefore = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/pdf')).length;
    expect(pdfCallsBefore).toBe(0);
    fireEvent.click(printBtn);
    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(calls.some((u) => u.includes('/invoices/INV-2026-000099/pdf?format=a4'))).toBe(true);
    });
  });

  it('applies search and date filters to the list query', async () => {
    mockFetchRoutes();
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    const search = screen.getByPlaceholderText('Order number, phone or SKU…');
    fireEvent.change(search, { target: { value: '03001234567' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-11-30' } });
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      const list = urls.filter((u) => u.includes('/orders?'));
      // dash-10 review fix: the LAST request must carry ALL THREE params
      // together — asserting "each param in some request" would pass even if
      // a later change dropped the others.
      const last = list[list.length - 1];
      expect(last).toContain('q=03001234567');
      expect(last).toContain('from=2026-11-01');
      expect(last).toContain('to=2026-11-30');
    });
  });

  it('surfaces a courier booking warning inline when fulfill falls back', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders/ord-1/fulfill')) {
        return jsonResponse(200, {
          order: { ...ORDER, status: 'shipped' },
          shipment: { id: 's1', trackingNo: 'M-1' },
          courierBooking: { booked: false, gateway: 'tcs', warning: 'HTTP 503; manual tracking was used' }
        });
      }
      return jsonResponse(200, { data: [ORDER], meta: { total: 1 } });
    });
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    // AUD-C1-044: courier + tracking come from the in-app PromptDialog.
    fireEvent.click(screen.getByRole('button', { name: 'Fulfill' }));
    await completeFulfillDialogs();
    // Inline live-region banner, never a blocking alert.
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Courier booking warning');
    expect(screen.getByRole('status').textContent).toContain('HTTP 503');
  });

  it('does not show a booking warning when the booking succeeded', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders/ord-1/fulfill')) {
        return jsonResponse(200, {
          order: { ...ORDER, status: 'shipped' },
          shipment: { id: 's1', trackingNo: 'GW-9' },
          courierBooking: { booked: true, gateway: 'tcs', courierTrackingNo: 'GW-9' }
        });
      }
      return jsonResponse(200, { data: [ORDER], meta: { total: 1 } });
    });
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    fireEvent.click(screen.getByRole('button', { name: 'Fulfill' }));
    await completeFulfillDialogs();
    await waitFor(() => {
      const calls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(calls.some((u) => u.includes('/orders/ord-1/fulfill'))).toBe(true);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows load errors inline and closes the drawer', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders/' + ORDER_ID)) return jsonResponse(404, { message: 'Order not found' });
      return jsonResponse(200, { data: [ORDER], meta: { total: 1 } });
    });
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText('Order not found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText('Order not found')).toBeNull());
  });

  it('dash-11: shows an empty-state row after an empty response', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders?')) return jsonResponse(200, { data: [], meta: { total: 0 } });
      return jsonResponse(200, {});
    });
    renderScreen();
    expect(await screen.findByText('No orders match this filter.')).toBeTruthy();
  });

  it('dash-11: shows skeleton rows while the first load is in flight', () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderScreen();
    expect(document.querySelectorAll('.sk').length).toBeGreaterThan(0);
  });

  it('dash-11: clears a stale error banner after a successful refresh', async () => {
    let fail = true;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders?')) {
        if (fail) {
          fail = false;
          return jsonResponse(500, { code: 'DB_DOWN', message: 'db down' });
        }
        return jsonResponse(200, { data: [ORDER], meta: { total: 1 } });
      }
      return jsonResponse(200, {});
    });
    renderScreen();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('db down');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByText('ORD-2026-000123')).toBeTruthy();
  });

  it('dash-22: translates TIMEOUT/NETWORK list errors through the i18n keys', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders?')) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      return jsonResponse(200, {});
    });
    renderScreen();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Request timed out');
  });

  it('SYS2-SEC-002: staff COD recording elevates via the PIN prompts after a 403 PIN_REQUIRED', async () => {
    localStorage.clear();
    setRoleToken('staff');
    let codAttempts = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/orders?')) return jsonResponse(200, { data: [{ ...ORDER, status: 'shipped' }], meta: { total: 1 } });
      if (url.includes('/orders/' + ORDER_ID + '/cod-delivered')) {
        codAttempts += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (headers['x-elevation-token'] === 'elev-9') return jsonResponse(200, {});
        return jsonResponse(403, { code: 'PIN_REQUIRED', message: 'Staff PIN required' });
      }
      if (url.includes('/auth/pin/verify')) return jsonResponse(200, { elevation_token: 'elev-9' });
      return jsonResponse(200, {});
    });
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    fireEvent.click(screen.getByRole('button', { name: 'COD delivered' }));
    // COD amount prompt first.
    fireEvent.change(await screen.findByRole('textbox', { name: 'COD collected (Rs):' }), { target: { value: '1500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    // 403 -> manager phone prompt (session-prefilled) -> PIN prompt -> retry.
    await screen.findByRole('textbox', { name: 'Manager phone for PIN verification:' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Enter 4–6 digit Manager PIN:' }), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(codAttempts).toBe(2));
    const codCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/cod-delivered'));
    const retryHeaders = (codCalls[1][1] as RequestInit).headers as Record<string, string>;
    expect(retryHeaders['x-elevation-token']).toBe('elev-9');
  });

  it('AUD-C1-037: a scoped support session shows the read-only banner and hides order mutations', async () => {
    localStorage.clear();
    setRoleToken('owner', true);
    mockFetchRoutes();
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    expect(screen.getByText('Read-only support session — changes are disabled.')).toBeTruthy();
    // Read-only affordance stays (View opens the read-only drawer)…
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy();
    // …but every order mutation is gone (no dead 403 buttons).
    expect(screen.queryByRole('button', { name: 'Fulfill' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Shipped' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pickup OTP' })).toBeNull();
  });

  it('AUD-C1-037: a staff session keeps order mutations (not OwnerGuard) and shows no banner', async () => {
    localStorage.clear();
    setRoleToken('staff');
    mockFetchRoutes();
    renderScreen();
    await screen.findByText('ORD-2026-000123');
    expect(screen.queryByText('Read-only support session — changes are disabled.')).toBeNull();
    // Staff may view/fulfill orders per the SRS — the gate must not use canMutate.
    expect(screen.getByRole('button', { name: 'Fulfill' })).toBeTruthy();
  });
});
