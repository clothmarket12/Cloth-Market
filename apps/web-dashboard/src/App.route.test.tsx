// dash-20: the ?tab= URL contract — deep links, canonical Today, sidebar
// clicks writing the URL, browser back/forward, staff gating on ?tab=settings,
// aria-current, and the support-param scrub that preserves ?tab=.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './lib/i18n';
import { clearSupportToken, getSupportToken } from './lib/api';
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
  // adm-06: the legacy support token now lives in module memory — clear it so
  // no test inherits another test's support session.
  clearSupportToken();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
  clearSupportToken();
  window.history.replaceState({}, '', '/');
});

function setRoleToken(role?: string, scoped = false): void {
  localStorage.setItem(
    'cm-dashboard-token',
    makeJwt(
      {
        tenant_id: '11111111-1111-4111-8111-111111111111',
        sub: 'owner-1',
        ...(role ? { role } : {}),
        ...(scoped ? { scoped: true } : {})
      },
      60_000
    )
  );
}

/** Shell endpoints every tab hits on mount; shapes stay renderable. */
function shellFetchMock(): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/dashboard/kpis')) {
      return jsonResponse(200, {
        salesPaisa: 0,
        orders: 0,
        avgOrderPaisa: 0,
        lowStockCount: 0,
        refundsPaisa: 0,
        lowStockItems: [],
        paymentMix: {}
      });
    }
    if (url.includes('/reports/sales/trend')) return jsonResponse(200, []);
    if (url.includes('/shop/onboarding')) return jsonResponse(200, { complete: true, steps: [] });
    if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 0 });
    if (url.includes('/notifications')) return jsonResponse(200, []);
    if (url.includes('/subscriptions/me')) return jsonResponse(404, { code: 'NO_SUBSCRIPTION' });
    if (url.includes('/plans')) return jsonResponse(200, []);
    if (url.includes('/staff')) return jsonResponse(200, []);
    if (url.includes('/api-keys')) return jsonResponse(200, []);
    if (url.includes('/webhooks')) return jsonResponse(200, []);
    if (url.includes('/products?')) {
      return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
    }
    if (url.includes('/categories')) return jsonResponse(200, []);
    if (url.includes('/customers?')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
    if (url.includes('/orders?')) return jsonResponse(200, { data: [], meta: { total: 0 } });
    if (url.includes('/shipping/zones')) return jsonResponse(200, []);
    if (url.includes('/reports/cod')) {
      return jsonResponse(200, {
        data: [],
        totals: { orders: 0, total_paisa: 0, collected_paisa: 0, outstanding_paisa: 0 }
      });
    }
    if (url.includes('/shop/settings')) return jsonResponse(200, { name: 'Demo', tax_classes: [] });
    if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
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

describe('App ?tab= routing (dash-20)', () => {
  it('opens a screen from a ?tab= deep link', async () => {
    shellFetchMock();
    setRoleToken('owner');
    window.history.replaceState({}, '', '?tab=catalog');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Catalog' })).toBeTruthy();
    // SYS2-UX-004: the shell now provides a page-level h1 above the screens.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'ClothMarket — Shop Dashboard' })
    ).toBeTruthy();
  });

  it('falls back to Today for an unknown ?tab=', async () => {
    shellFetchMock();
    setRoleToken('owner');
    window.history.replaceState({}, '', '?tab=bogus');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeTruthy();
  });

  it('writes the tab to the URL when a sidebar button is clicked', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(screen.getByRole('button', { name: /Orders/ }));
    expect(window.location.search).toContain('tab=orders');
    expect(await screen.findByRole('heading', { name: 'Orders' })).toBeTruthy();
  });

  it('PERF-008: revisiting a tab keeps the mounted screen and does not refetch its KPIs', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    await screen.findByRole('heading', { name: 'Today' });
    const kpiCalls = () =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/dashboard/kpis')).length;
    const before = kpiCalls();
    expect(before).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: /Orders/ }));
    await screen.findByRole('heading', { name: 'Orders' });
    fireEvent.click(screen.getByRole('button', { name: /Today/ }));
    await screen.findByRole('heading', { name: 'Today' });
    // The Today pane stayed mounted (hidden) — no second KPI/trend fetch.
    expect(kpiCalls()).toBe(before);
    const trendCalls = () =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/reports/sales/trend')).length;
    expect(trendCalls()).toBe(1);
  });

  it('canonicalizes Today with no ?tab=', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(screen.getByRole('button', { name: /Orders/ }));
    expect(window.location.search).toContain('tab=orders');
    fireEvent.click(screen.getByRole('button', { name: /Today/ }));
    expect(window.location.search).toBe('');
  });

  it('browser back returns to the previous screen', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(screen.getByRole('button', { name: /Orders/ }));
    await screen.findByRole('heading', { name: 'Orders' });
    fireEvent.click(screen.getByRole('button', { name: /Catalog/ }));
    await screen.findByRole('heading', { name: 'Catalog' });
    // jsdom's history.back() traversal is flaky ("Not implemented:
    // navigation to another Document") — drive the same popstate listener
    // the hook subscribes to, deterministically.
    window.history.replaceState({}, '', '?tab=orders');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Orders' })).toBeTruthy());
    expect(window.location.search).toContain('tab=orders');
  });

  it('?tab=settings deep link for a staff token renders Today instead of an empty pane', async () => {
    shellFetchMock();
    setRoleToken('staff');
    window.history.replaceState({}, '', '?tab=settings');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
  });

  it('aria-current follows the active tab', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    fireEvent.click(screen.getByRole('button', { name: /Catalog/ }));
    await screen.findByRole('heading', { name: 'Catalog' });
    const catalogBtn = screen.getByRole('button', { name: /Catalog/ });
    expect(catalogBtn.getAttribute('aria-current')).toBe('page');
    const todayBtn = screen.getByRole('button', { name: /Today/ });
    expect(todayBtn.getAttribute('aria-current')).toBeNull();
  });

  it('scrubs the support params from the URL but keeps ?tab=', async () => {
    shellFetchMock();
    const supportToken = makeJwt(
      { tenant_id: '11111111-1111-4111-8111-111111111111', sub: 'owner-1', role: 'owner', scoped: true },
      60_000
    );
    window.history.replaceState({}, '', '?support_token=' + supportToken + '&shop=demo-shop&tab=catalog');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Catalog' })).toBeTruthy();
    expect(window.location.search).toBe('?tab=catalog');
    // AUD-C4-024: the legacy scoped token is held in module memory, never in
    // the owner's cm-dashboard-token storage slot.
    expect(getSupportToken()).toBe(supportToken);
    expect(localStorage.getItem('cm-dashboard-token')).toBeNull();
  });

  it('6.6: clicking a low-stock row on Today lands on ?tab=catalog&low=1', async () => {
    // Same shell endpoints, but Today's KPIs report two low-stock items so
    // the drill-down affordances render.
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/dashboard/kpis')) {
        return jsonResponse(200, {
          salesPaisa: 0,
          orders: 0,
          avgOrderPaisa: 0,
          lowStockCount: 1,
          refundsPaisa: 0,
          lowStockItems: [{ sku: 'SKU-LOW', stock: 1, threshold: 5, productName: 'Low Kameez' }],
          paymentMix: {}
        });
      }
      if (url.includes('/reports/sales/trend')) return jsonResponse(200, []);
      if (url.includes('/shop/onboarding')) return jsonResponse(200, { complete: true, steps: [] });
      if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 0 });
      if (url.includes('/notifications')) return jsonResponse(200, []);
      if (url.includes('/subscriptions/me')) return jsonResponse(404, { code: 'NO_SUBSCRIPTION' });
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/staff')) return jsonResponse(200, []);
      if (url.includes('/api-keys')) return jsonResponse(200, []);
      if (url.includes('/webhooks')) return jsonResponse(200, []);
      if (url.includes('/products?')) {
        return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
      }
      if (url.includes('/categories')) return jsonResponse(200, []);
      if (url.includes('/customers?')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
      if (url.includes('/orders?')) return jsonResponse(200, { data: [], meta: { total: 0 } });
      if (url.includes('/shipping/zones')) return jsonResponse(200, []);
      if (url.includes('/reports/cod')) {
        return jsonResponse(200, {
          data: [],
          totals: { orders: 0, total_paisa: 0, collected_paisa: 0, outstanding_paisa: 0 }
        });
      }
      if (url.includes('/shop/settings')) return jsonResponse(200, { name: 'Demo', tax_classes: [] });
      if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
      return jsonResponse(200, {});
    });
    setRoleToken('owner');
    renderApp();
    const row = (await screen.findByText('Low Kameez')).closest('button');
    expect(row).not.toBeNull();
    // Both the KPI card and the row are drill-down buttons.
    expect(screen.getAllByRole('button', { name: 'View low-stock items in the catalog' }).length).toBe(2);
    fireEvent.click(row as HTMLElement);
    expect(await screen.findByRole('heading', { name: 'Catalog' })).toBeTruthy();
    expect(window.location.search).toContain('tab=catalog');
    expect(window.location.search).toContain('low=1');
  });

  it('6.6: navigating away from catalog drops the ?low= flag', async () => {
    shellFetchMock();
    setRoleToken('owner');
    window.history.replaceState({}, '', '?tab=catalog&low=1');
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Catalog' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Today/ }));
    expect(window.location.search).toBe('');
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeTruthy();
  });
});
