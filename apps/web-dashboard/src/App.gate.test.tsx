// dash-01: App-level session gate — the owner shell renders only for a valid
// session; expired tokens refresh silently; otherwise the LoginScreen shows.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    if (url.includes('/auth/refresh')) return jsonResponse(401, { code: 'REFRESH_INVALID' });
    // dash-15: Settings panels fetch these on open.
    if (url.includes('/staff')) return jsonResponse(200, []);
    if (url.includes('/api-keys')) return jsonResponse(200, []);
    if (url.includes('/webhooks')) return jsonResponse(200, []);
    // cs-06: Catalog / Customers / Shipping / Security mount fetches.
    if (url.includes('/products?')) {
      return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
    }
    if (url.includes('/categories')) return jsonResponse(200, []);
    if (url.includes('/customers?')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
    if (url.includes('/shipping/zones')) return jsonResponse(200, []);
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
  // dash-15: Settings panels fetch these on open.
  if (url.includes('/staff')) return jsonResponse(200, []);
  if (url.includes('/api-keys')) return jsonResponse(200, []);
  if (url.includes('/webhooks')) return jsonResponse(200, []);
  // cs-06: Catalog / Customers / Shipping / Security mount fetches.
  if (url.includes('/products?')) {
    return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
  }
  if (url.includes('/categories')) return jsonResponse(200, []);
  if (url.includes('/customers?')) return jsonResponse(200, { data: [], meta: { page: 1, page_size: 20, total: 0 } });
  if (url.includes('/shipping/zones')) return jsonResponse(200, []);
  if (url.includes('/shop/settings')) return jsonResponse(200, { name: 'Demo', tax_classes: [] });
  if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
  return jsonResponse(200, {});
}

describe('Settings gating (dash-15)', () => {
  const setRoleToken = (role?: string, scoped = false) => {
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
  };

  it('shows the Settings nav for an owner token and opens the Settings screen', async () => {
    shellFetchMock();
    setRoleToken('owner');
    renderApp();
    // dash-15: the nav button renders as '🛠 Settings' (emoji text node), so
    // exact-name queries are vacuous — use a regex for every assertion.
    fireEvent.click(await screen.findByRole('button', { name: /Settings/ }));
    expect(await screen.findByText('Invite staff')).toBeTruthy();
  });

  it('shows the Settings nav for a platform-admin token', async () => {
    shellFetchMock();
    setRoleToken('admin');
    renderApp();
    // NB: a real platform-admin token (no tenant_id) would render the tab
    // while every panel GET degrades (OWNER_REQUIRED) — isOwner mirrors
    // OwnerGuard parity. The gate here asserts nav visibility only.
    expect(await screen.findByRole('button', { name: /Settings/ })).toBeTruthy();
  });

  it('hides the Settings nav for staff tokens', async () => {
    shellFetchMock();
    setRoleToken('staff');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    expect(screen.queryByRole('button', { name: /Settings/ })).toBeNull();
  });

  it('hides the Settings nav for manager tokens', async () => {
    shellFetchMock();
    setRoleToken('manager');
    renderApp();
    await screen.findByRole('button', { name: 'Sign out' });
    expect(screen.queryByRole('button', { name: /Settings/ })).toBeNull();
  });

  it('renders Settings read-only for a scoped support token', async () => {
    shellFetchMock();
    // dash-15 review fix: real support tokens carry role 'owner' + scoped
    // (admin.service openSupportSession) — not role 'admin'.
    setRoleToken('owner', true);
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: /Settings/ }));
    // cs-06: the shared ReadOnlyBanner (common.readOnlyNote) replaces the
    // Settings-local copy.
    await screen.findByText('Read-only support session — changes are disabled.');
    expect(screen.queryByText('Invite staff')).toBeNull();
  });
});

describe('cs-06 owner control gating (role-aware UI)', () => {
  const setRoleToken = (role: string, scoped = false) => {
    localStorage.setItem(
      'cm-dashboard-token',
      makeJwt(
        {
          tenant_id: '11111111-1111-4111-8111-111111111111',
          sub: 'owner-1',
          role,
          ...(scoped ? { scoped: true } : {})
        },
        60_000
      )
    );
  };

  it('manager token hides Catalog/Customers/Shipping mutation controls but keeps the Security PIN panel', async () => {
    shellFetchMock();
    setRoleToken('manager');
    renderApp();
    // Catalog
    fireEvent.click(await screen.findByRole('button', { name: /Catalog/ }));
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save product/ })).toBeNull();
    // Customers
    fireEvent.click(screen.getByRole('button', { name: /Customers/ }));
    expect(screen.queryByRole('button', { name: /Merge/ })).toBeNull();
    // Shipping
    fireEvent.click(screen.getByRole('button', { name: /Shipping/ }));
    expect(screen.queryByRole('button', { name: /Save zone/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    // Security: the manager PIN panel stays (manager may set the PIN,
    // auth.controller.ts pin/set role check); shop/tax saves disappear.
    fireEvent.click(screen.getByRole('button', { name: /Security/ }));
    await screen.findByRole('button', { name: /Save Manager PIN/ });
    expect(screen.queryByRole('button', { name: /Save shop settings/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save tax settings/ })).toBeNull();
  });

  it('scoped owner token renders the Catalog read-only banner and hides Add category', async () => {
    shellFetchMock();
    setRoleToken('owner', true);
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: /Catalog/ }));
    await screen.findByText('Read-only support session — changes are disabled.');
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save product/ })).toBeNull();
  });
});
