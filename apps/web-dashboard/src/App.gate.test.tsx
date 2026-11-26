// dash-01: App-level session gate — the owner shell renders only for a valid
// session; expired tokens refresh silently; otherwise the LoginScreen shows.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './lib/i18n';
import App from './App';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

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

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

// Dashboards endpoints the shell hits on mount; real shapes so screens don't
// render 'Rs NaN' or crash on .map().
function shellFetchMock(): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/dashboard/kpis')) {
      return jsonResponse(200, {
        sales_paisa: 0,
        orders: 0,
        avg_order_paisa: 0,
        low_stock_count: 0,
        refunds_paisa: 0,
        low_stock_items: [],
        payment_mix: {}
      });
    }
    if (url.includes('/reports/sales/trend')) return jsonResponse(200, []);
    if (url.includes('/shop/onboarding')) return jsonResponse(200, { complete: true, steps: [] });
    if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 0 });
    if (url.includes('/notifications')) return jsonResponse(200, []);
    if (url.includes('/subscriptions/me')) return jsonResponse(404, { code: 'NO_SUBSCRIPTION' });
    if (url.includes('/plans')) return jsonResponse(200, []);
    if (url.includes('/auth/refresh')) return jsonResponse(401, { code: 'REFRESH_INVALID' });
    return jsonResponse(200, {});
  });
}

function renderApp(): void {
  render(
    <I18nProvider>
      <App />
    </I18nProvider>
  );
}

describe('App session gate (dash-01)', () => {
  it('shows the LoginScreen when there is no stored token', async () => {
    shellFetchMock();
    renderApp();
    expect(await screen.findByText('Sign in to your shop')).toBeTruthy();
  });

  it('renders the shell for a stored, unexpired token', async () => {
    shellFetchMock();
    localStorage.setItem(
      'cm-dashboard-token',
      makeJwt({ tenant_id: '11111111-1111-4111-8111-111111111111' }, 60_000)
    );
    renderApp();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('rejects a malformed stored token and shows the LoginScreen', async () => {
    shellFetchMock();
    localStorage.setItem('cm-dashboard-token', 'garbage-token');
    renderApp();
    expect(await screen.findByText('Sign in to your shop')).toBeTruthy();
  });

  it('refreshes an expired token silently via POST /auth/refresh', async () => {
    localStorage.setItem(
      'cm-dashboard-token',
      makeJwt({ tenant_id: '11111111-1111-4111-8111-111111111111' }, -60_000)
    );
    localStorage.setItem('cm-dashboard-refresh', 'rt-valid');
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/refresh')) {
        const req = JSON.parse(String(init?.body));
        expect(req.refresh_token).toBe('rt-valid');
        return jsonResponse(200, {
          access_token: makeJwt(
            { tenant_id: '11111111-1111-4111-8111-111111111111' },
            60_000
          ),
          refresh_token: 'rt-rotated'
        });
      }
      return shellResponseFor(url);
    });
    renderApp();
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(localStorage.getItem('cm-dashboard-refresh')).toBe('rt-rotated');
  });

  it('falls back to the LoginScreen when refresh is rejected', async () => {
    localStorage.setItem(
      'cm-dashboard-token',
      makeJwt({ tenant_id: '11111111-1111-4111-8111-111111111111' }, -60_000)
    );
    localStorage.setItem('cm-dashboard-refresh', 'rt-revoked');
    shellFetchMock();
    renderApp();
    expect(await screen.findByText('Sign in to your shop')).toBeTruthy();
  });
});

function shellResponseFor(url: string): Response {
  if (url.includes('/dashboard/kpis')) {
    return jsonResponse(200, {
      sales_paisa: 0,
      orders: 0,
      avg_order_paisa: 0,
      low_stock_count: 0,
      refunds_paisa: 0,
      low_stock_items: [],
      payment_mix: {}
    });
  }
  if (url.includes('/reports/sales/trend')) return jsonResponse(200, []);
  if (url.includes('/shop/onboarding')) return jsonResponse(200, { complete: true, steps: [] });
  if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 0 });
  if (url.includes('/notifications')) return jsonResponse(200, []);
  if (url.includes('/subscriptions/me')) return jsonResponse(404, { code: 'NO_SUBSCRIPTION' });
  if (url.includes('/plans')) return jsonResponse(200, []);
  return jsonResponse(200, {});
}
