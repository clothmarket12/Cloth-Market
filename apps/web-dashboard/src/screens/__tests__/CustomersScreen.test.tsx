// dash-15: CustomersScreen — list rendering and the customer detail drawer.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import CustomersScreen from '../CustomersScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const fetchMock = vi.fn();

const CUSTOMER = {
  id: 'c-1',
  name: 'Sana',
  phone: '03001234567',
  email: 'sana@example.com',
  addresses: ['Model Town, Lahore'],
  notes: 'Prefers COD',
  totalOrders: 3,
  totalSpentPaisa: 450000,
  lastOrderAt: '2026-11-20T10:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z'
};

function setRoleToken(role: string, scoped = false): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(
    JSON.stringify({
      tenant_id: '11111111-1111-4111-8111-111111111111',
      sub: 'owner-1',
      role,
      ...(scoped ? { scoped: true } : {}),
      exp: Math.floor(Date.now() / 1000) + 3600
    })
  )
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  setRoleToken('owner');
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/customers/c-1')) return jsonResponse(200, CUSTOMER);
    if (url.includes('/customers')) {
      return jsonResponse(200, { data: [CUSTOMER], meta: { page: 1, page_size: 20, total: 1 } });
    }
    return jsonResponse(404, { code: 'NOT_FOUND', message: 'nope' });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

function renderScreen(): void {
  render(
    <I18nProvider>
      <CustomersScreen />
    </I18nProvider>
  );
}

describe('CustomersScreen (dash-15)', () => {
  it('renders the customers list', async () => {
    renderScreen();
    expect(await screen.findByText('Sana')).toBeTruthy();
    expect(screen.getByText('03001234567')).toBeTruthy();
  });

  it('opens the detail drawer from GET /customers/:id', async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'View Sana' }));
    const dialog = await screen.findByRole('dialog');
    // dash-15 review fix: the list also renders the email column, so scope
    // the assertions to the drawer via within().
    expect(within(dialog).getByText(/sana@example\.com/)).toBeTruthy();
    expect(within(dialog).getByText('Model Town, Lahore')).toBeTruthy();
    expect(within(dialog).getByText(/Prefers COD/)).toBeTruthy();
  });

  it('closes the detail drawer', async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'View Sana' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows an error when the customer is not found', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/customers/c-1')) return jsonResponse(404, { code: 'CUSTOMER_NOT_FOUND', message: 'CUSTOMER_NOT_FOUND' });
      if (url.includes('/customers')) {
        return jsonResponse(200, { data: [CUSTOMER], meta: { page: 1, page_size: 20, total: 1 } });
      }
      return jsonResponse(404, { code: 'NOT_FOUND', message: 'nope' });
    });
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'View Sana' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cs-06: a manager token hides the Merge button and the selection column', async () => {
    setRoleToken('manager');
    renderScreen();
    expect(await screen.findByText('Sana')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Merge/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Select Sana/ })).toBeNull();
  });
});
