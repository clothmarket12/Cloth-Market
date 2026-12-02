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

  it('AUD-C1-045: renders timestamps in fixed PKT (not the browser timezone)', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      // 20:00 UTC is 01:00 the NEXT day in PKT — the date must not drift.
      const nearMidnight = { ...CUSTOMER, lastOrderAt: '2026-11-30T20:00:00.000Z' };
      if (url.includes('/customers/c-1')) return jsonResponse(200, nearMidnight);
      if (url.includes('/customers')) {
        return jsonResponse(200, { data: [nearMidnight], meta: { page: 1, page_size: 20, total: 1 } });
      }
      return jsonResponse(404, { code: 'NOT_FOUND', message: 'nope' });
    });
    renderScreen();
    expect(await screen.findByText('01 Dec 2026, 01:00 am PKT')).toBeTruthy();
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

  it('SYS3-DSH-001: the detail dialog focuses its close button and closes on Escape', async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'View Sana' }));
    await screen.findByRole('dialog');
    // Initial focus lands on the close button (useModalA11y).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toBe(document.activeElement));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('SYS3-DSH-002: search applies on Enter/button, not per keystroke', async () => {
    renderScreen();
    await screen.findByText('Sana');
    const callsBefore = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/customers?')).length;

    const input = screen.getByPlaceholderText('Search name / phone');
    fireEvent.change(input, { target: { value: 'Sana' } });
    // Typing alone must not refetch the full list.
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/customers?')).length).toBe(callsBefore);

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/customers?'));
      expect(calls.length).toBeGreaterThan(callsBefore);
      expect(String(calls[calls.length - 1][0])).toContain('q=Sana');
    });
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

  it('dash-14: confirms a merge with the explicit keep/merge direction before POSTing', async () => {
    const OTHER = { ...CUSTOMER, id: 'c-2', name: 'Ali', phone: '03009998888', email: '' };
    let mergedBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/customers/merge')) {
        mergedBody = JSON.parse(String(init?.body));
        return jsonResponse(200, { merged: true });
      }
      if (url.includes('/customers/c-1')) return jsonResponse(200, CUSTOMER);
      if (url.includes('/customers/c-2')) return jsonResponse(200, OTHER);
      if (url.includes('/customers')) {
        return jsonResponse(200, { data: [CUSTOMER, OTHER], meta: { page: 1, page_size: 20, total: 2 } });
      }
      return jsonResponse(404, { code: 'NOT_FOUND', message: 'nope' });
    });
    renderScreen();
    await screen.findByText('Sana');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Sana' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Ali' }));
    fireEvent.click(screen.getByRole('button', { name: 'Merge (2/2)' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Merge customers?' });
    expect(dialog.textContent).toContain('Keep Sana, merge Ali into it.');
    // Cancel sends no POST.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mergedBody).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Confirm sends POST /customers/merge in the stated direction.
    fireEvent.click(screen.getByRole('button', { name: 'Merge (2/2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, merge customers' }));
    await waitFor(() => expect(mergedBody).toEqual({ keep_id: 'c-1', merge_id: 'c-2' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
