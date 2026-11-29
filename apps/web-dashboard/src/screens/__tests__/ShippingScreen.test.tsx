// dash-11/dash-14: ShippingScreen — loading skeletons, empty state, the
// role=alert error banner that clears on the next successful refresh, and
// the delete-zone confirmation dialog.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import ShippingScreen from '../ShippingScreen';

const ZONE = {
  id: 'z-1',
  city: 'Karachi',
  areas: ['Clifton', 'Saddar'],
  chargePaisa: 30000,
  freeAbovePaisa: 500000,
  deliveryDays: 2,
  active: true
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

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

function renderScreen(): void {
  render(
    <I18nProvider>
      <ShippingScreen />
    </I18nProvider>
  );
}

function routeZones(zones: unknown[], impl?: (url: string, init?: RequestInit) => Promise<Response>): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // CodSummary mounts on the same screen and fetches its own report.
    if (url.includes('/reports/cod')) {
      return jsonResponse(200, {
        data: [],
        totals: { orders: 0, total_paisa: 0, collected_paisa: 0, outstanding_paisa: 0 }
      });
    }
    if (url.includes('/shipping/zones') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, zones);
    if (impl) return impl(url, init);
    throw new Error('unexpected fetch: ' + url);
  });
}

describe('ShippingScreen (dash-11/14)', () => {
  it('shows an empty-state row when there are no zones', async () => {
    routeZones([]);
    renderScreen();
    expect(await screen.findByText('No delivery zones yet.')).toBeTruthy();
  });

  it('shows skeleton rows while the first load is in flight', () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderScreen();
    expect(document.querySelectorAll('.sk').length).toBeGreaterThan(0);
  });

  it('renders the error banner with role=alert and clears it after a successful refresh', async () => {
    let fail = true;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/reports/cod')) {
        return jsonResponse(200, {
          data: [],
          totals: { orders: 0, total_paisa: 0, collected_paisa: 0, outstanding_paisa: 0 }
        });
      }
      if (url.includes('/shipping/zones') && (init?.method ?? 'GET') === 'GET') {
        if (fail) {
          fail = false; // fail only the initial load
          return jsonResponse(500, { code: 'DB_DOWN', message: 'db down' });
        }
        return jsonResponse(200, []);
      }
      if (url.endsWith('/shipping/zones') && init?.method === 'POST') return jsonResponse(201, { id: 'z-2' });
      throw new Error('unexpected fetch: ' + url);
    });
    renderScreen();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('db down');
    // ShippingScreen has no Refresh button — drive the next run through the
    // add-zone form (review note), which refreshes the list on success.
    fireEvent.change(screen.getByPlaceholderText('Karachi'), { target: { value: 'Lahore' } });
    fireEvent.change(screen.getByPlaceholderText('300'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save zone' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('opens the delete confirmation and sends DELETE only on confirm', async () => {
    let deleted: string | null = null;
    routeZones([ZONE], async (url, init) => {
      if (url.includes('/shipping/zones/z-1') && init?.method === 'DELETE') {
        deleted = url;
        return jsonResponse(200, { deleted: true });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete delivery zone?' });
    expect(dialog.textContent).toContain('Karachi');
    // Cancel sends no DELETE.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleted).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Confirm sends the DELETE and closes the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete zone' }));
    await waitFor(() => expect(deleted).toBe('http://localhost:3000/api/v1/shipping/zones/z-1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
