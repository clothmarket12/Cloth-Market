// Smoke test for the web-admin console (cycle-5: frontend coverage).
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// adm-09/adm-15: shops and audit-log now return { data, meta } envelopes.
function emptyPage() {
  return { data: [], meta: { next_cursor: null, has_more: false, total: 0 } };
}

function pageOf<T>(data: T[]) {
  return { data, meta: { next_cursor: null, has_more: false, total: data.length } };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  // SYS3-ADM-001: the boot gate renders only the login card without a token,
  // so shell-rendering tests sign in first via a stored access token.
  localStorage.setItem('cm-admin-token', 'test-access-token');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const adminUser = {
  id: 'u-1',
  phone: '03001112222',
  email: '',
  name: 'Alice Owner',
  status: 'active',
  locale: 'en',
  createdAt: '2026-11-01T00:00:00Z',
  tenants: []
};

describe('web-admin App', () => {
  it('renders the shell and the default Shops tab with empty data', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) {
        return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      }
      if (url.includes('/admin/platform/settings')) return jsonResponse(200, []);
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 0,
          approved_shops: 0,
          pending_shops: 0,
          suspended_shops: 0,
          deleted_shops: 0,
          active_subscriptions: 0,
          mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });

    render(<App />);

    expect(await screen.findByText('ClothMarket · Admin')).toBeTruthy();
    // SYS2-UX-004: the shell now exposes a page-level h1 (visually hidden).
    expect(await screen.findByRole('heading', { level: 1, name: 'ClothMarket — Platform admin' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Shops' })).toBeTruthy();
  });

  it('SYS3-ADM-001: an unauthenticated boot renders only the login card and fires no admin requests', async () => {
    localStorage.clear();
    render(<App />);

    expect(await screen.findByText('Admin OTP + 2FA Sign In')).toBeTruthy();
    expect(screen.queryByText('ClothMarket · Admin')).toBeNull();
    // The boot gate skips the unauthenticated data burst entirely.
    const adminCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/'));
    expect(adminCalls).toHaveLength(0);
  });

  it('AUD-C3-027: still paints (the login card) when localStorage.getItem throws', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/platform/settings')) return jsonResponse(200, []);
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 0, approved_shops: 0, pending_shops: 0, suspended_shops: 0,
          deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    // A browser with storage blocked throws on every localStorage read; the
    // guarded boot path must still paint (now the login card, since no token
    // can be read) instead of crashing.
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage is blocked');
    });
    try {
      render(<App />);
      expect(await screen.findByText('Admin OTP + 2FA Sign In')).toBeTruthy();
      expect(screen.queryByText('ClothMarket · Admin')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('opens the in-console shop workspace with the reason banner and per-click support deep links (adm-06)', async () => {
    const shop = {
      id: 'shop-1',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      planName: 'Pro',
      suspendedReason: null,
      createdAt: '2026-11-01T00:00:00Z'
    };
    const detail = {
      ...shop,
      tenantId: '11111111-1111-4111-8111-111111111111',
      planId: null,
      owner: { name: 'Ayesha Owner', phone: '+923001112222', email: null },
      counts: { products: 2, orders: 3, invoices: 3, customers: 1 },
      settings: { city: 'Lahore', phone: '', address: '', tax_classes: [], invoice_prefix: 'INV' },
      // SYS2-ADM-002: the detail now renders the pending payment reference.
      subscriptionStatus: 'pending_payment',
      subscriptionPaymentRef: 'PAY-REF-123',
      subscriptionRequestedAt: '2026-11-20T00:00:00Z'
    };
    const supportCode = '9f3c2a1b8d7e6f5041322110aabbccdd';
    let supportMints = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/admin/shops/shop-1/support-session') && method === 'POST') {
        supportMints += 1;
        return jsonResponse(201, { code: supportCode, expires_in: 120 });
      }
      // adm-25: the detail branch must precede the generic list branch.
      if (url.includes('/admin/shops/shop-1') && method === 'GET') return jsonResponse(200, detail);
      if (url.includes('/admin/shops') && method === 'GET') return jsonResponse(200, pageOf([shop]));
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + method);
    });
    // adm-06/ADM-007: the tab is pre-opened synchronously (before the mint
    // POST) and navigated once the one-time code arrives. jsdom has no
    // window.open, so return a minimal window stub.
    const opened = { location: { href: '' }, close: vi.fn(), opener: {} as unknown };
    const openMock = vi.fn((..._args: unknown[]) => opened);
    vi.stubGlobal('open', openMock);

    const view = render(<App />);

    // Opening the workspace runs the audited support flow (reason prompt).
    fireEvent.click(await screen.findByText('Open workspace'));
    // adm-21: the prompt input's accessible name is the stable 'Input value'
    // label (its message is the dialog description).
    fireEvent.change(await screen.findByRole('textbox', { name: 'Input value' }), {
      target: { value: 'Dispute investigation' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    // The banner carries the logged reason; the detail renders owner + counts.
    expect(await screen.findByText(/Dispute investigation/)).toBeTruthy();
    // SYS4-ADM-003: owner name/phone are bidi-isolated (<bdi>) fragments now.
    expect(await screen.findByText(/Ayesha Owner/)).toBeTruthy();
    expect(await screen.findByText(/\+923001112222/)).toBeTruthy();
    expect(await screen.findByText('Products')).toBeTruthy();
    // SYS2-ADM-002: the pending payment ref + requested time are visible.
    expect(await screen.findByText('PAY-REF-123')).toBeTruthy();
    expect(screen.getByText(/Payment ref:/)).toBeTruthy();
    expect(screen.getByText(/20 Nov 2026, 05:00 am PKT/)).toBeTruthy();
    // The scoped token NEVER appears in the console DOM.
    expect(view.container.innerHTML).not.toContain('scoped_token');
    expect(view.container.innerHTML).not.toContain('support_token=');
    expect(supportMints).toBe(1); // the audited mint on workspace open

    // Each deep-link click re-mints a fresh single-use code and opens the
    // dashboard with ?support_code=.
    fireEvent.click(screen.getByRole('button', { name: 'Orders & invoices →' }));
    await waitFor(() => expect(supportMints).toBe(2));
    expect(openMock).toHaveBeenCalledTimes(1);
    // ADM-007: the open happens inside the click gesture (about:blank), and
    // the minted link is navigated into it after the await.
    expect(openMock.mock.calls[0][0]).toBe('about:blank');
    expect(openMock.mock.calls[0][1]).toBe('_blank');
    await waitFor(() => expect(opened.location.href).toContain('support_code=' + supportCode));
    expect(opened.location.href).toContain('shop=demo-shop');
    expect(opened.location.href).toContain('tab=orders');
    expect(opened.location.href).not.toContain('support_token');

    // Back returns to the shops table.
    fireEvent.click(await screen.findByText('← Back to shops'));
    expect(await screen.findByText('Open workspace')).toBeTruthy();
  });

  it('ADM-007: a blocked popup keeps a copyable one-time support link with its code TTL', async () => {
    const shop = {
      id: 'shop-1',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      planName: 'Pro',
      suspendedReason: null,
      createdAt: '2026-11-01T00:00:00Z'
    };
    const detail = {
      ...shop,
      tenantId: '11111111-1111-4111-8111-111111111111',
      planId: null,
      owner: { name: 'Ayesha Owner', phone: '+923001112222', email: null },
      counts: { products: 2, orders: 3, invoices: 3, customers: 1 },
      settings: { city: 'Lahore', phone: '', address: '', tax_classes: [], invoice_prefix: 'INV' }
    };
    const supportCode = '9f3c2a1b8d7e6f5041322110aabbccdd';
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/admin/shops/shop-1/support-session') && method === 'POST') {
        return jsonResponse(201, { code: supportCode, expires_in: 120 });
      }
      if (url.includes('/admin/shops/shop-1') && method === 'GET') return jsonResponse(200, detail);
      if (url.includes('/admin/shops') && method === 'GET') return jsonResponse(200, pageOf([shop]));
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + method);
    });
    // A stricter popup blocker returns null even for the synchronous open.
    const openMock = vi.fn(() => null);
    vi.stubGlobal('open', openMock);
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });

    try {
      render(<App />);
      fireEvent.click(await screen.findByText('Open workspace'));
      fireEvent.change(await screen.findByRole('textbox', { name: 'Input value' }), {
        target: { value: 'Dispute investigation' }
      });
      fireEvent.click(screen.getByRole('button', { name: 'OK' }));
      expect(await screen.findByText(/Dispute investigation/)).toBeTruthy();
      // The banner surfaces the real code TTL (120s), not the old 15-minute copy.
      expect(screen.getByText(/expires in 2 minute/)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Today / KPIs →' }));
      const copyBtn = await screen.findByRole('button', { name: 'Copy support link' });
      expect(screen.getByText(/blocked the dashboard tab/i)).toBeTruthy();
      fireEvent.click(copyBtn);
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));
      const copied = String(clipboard.writeText.mock.calls[0][0]);
      expect(copied).toContain('support_code=' + supportCode);
      expect(copied).toContain('shop=demo-shop');
      expect(copied).toContain('tab=today');
      expect(await screen.findByText('Link copied.')).toBeTruthy();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('blocks a user through the in-app confirm modal (no native dialogs)', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/users') && (!init || init.method === undefined || init.method === 'GET')) {
        return jsonResponse(200, { data: [adminUser], meta: { page: 1, page_size: 20, total: 1 } });
      }
      if (url.includes('/admin/users/u-1/status')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

    render(<App />);

    // Switch to the Users tab and wait for the row.
    fireEvent.click(await screen.findByText('👥 Users'));
    expect(await screen.findByText('Alice Owner')).toBeTruthy();

    // The Block button opens our modal — not window.confirm.
    fireEvent.click(await screen.findByText('Block'));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(dialog.textContent).toContain('Block user Alice Owner (03001112222)?'));

    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/users/u-1/status'));
      expect(statusCalls.length).toBe(1);
    });
  });

  it('ADM-01: enrolls TOTP when sign-in returns TOTP_ENROLL_REQUIRED', async () => {
    localStorage.clear();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/otp/verify')) {
        return jsonResponse(403, {
          code: 'TOTP_ENROLL_REQUIRED',
          message: 'Platform admin must enroll TOTP before sign in',
          enroll_token: 'enroll-jwt-token',
          expires_in: 900
        });
      }
      if (url.includes('/auth/2fa/enroll')) {
        return jsonResponse(201, { secret: 'JBSWY3DPEHPK3PXP', otpauth_url: 'otpauth://totp/ClothMarket:test?secret=JBSWY3DPEHPK3PXP' });
      }
      if (url.includes('/auth/2fa/verify')) {
        return jsonResponse(200, { valid: true });
      }
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

    render(<App />);

    // SYS3-ADM-001: an unauthenticated boot renders the login card directly
    // (no shell), so fill the form and trigger sign-in without opening it.
    await screen.findByText('Admin OTP + 2FA Sign In');
    fireEvent.change(screen.getByPlaceholderText('Admin phone'), { target: { value: '03009999999' } });
    fireEvent.change(screen.getByPlaceholderText('6-digit OTP'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Sign In' }));

    // The enrollment panel appears with the enroll-token-driven secret.
    expect(await screen.findByText('Enroll TOTP (required for platform admin)')).toBeTruthy();
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeTruthy();

    // Confirm with a 6-digit code → /auth/2fa/verify with the enroll token.
    const codeInput = screen.getByPlaceholderText('6-digit authenticator code');
    fireEvent.change(codeInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm enrollment' }));

    await waitFor(() => {
      const enrollCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/auth/2fa/enroll'));
      const verifyCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/auth/2fa/verify'));
      expect(enrollCalls.length).toBe(1);
      expect(verifyCalls.length).toBe(1);
    });
    // The panel closes after confirmation.
    await waitFor(() => {
      expect(screen.queryByText('Enroll TOTP (required for platform admin)')).toBeNull();
    });
  });

  it('adm-08 Billing: Run dunning pass POSTs and shows the result summary', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/billing/run-dunning')) return jsonResponse(201, { dunning: 2, suspended: 1 });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    fireEvent.click(await screen.findByRole('button', { name: 'Run dunning pass' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/billing/run-dunning'));
      expect(calls.length).toBe(1);
      expect((calls[0][1] as RequestInit).method).toBe('POST');
    });
    expect(await screen.findByText(/2 → dunning, 1 → suspended/)).toBeTruthy();
  });

  it('adm-08 Billing: Cancel subscription prompts for a reason and POSTs the cancel', async () => {
    const shopWithSub = {
      id: 'shop-1',
      slug: 'shop-one',
      name: 'Shop One',
      city: 'Lahore',
      status: 'approved',
      planName: 'Pro',
      subscriptionCycle: 'monthly',
      subscriptionStatus: 'active',
      suspendedReason: null,
      createdAt: '2026-11-01T00:00:00Z'
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/shops/shop-1/subscription/cancel')) {
        return jsonResponse(201, { id: 'sub-1', status: 'cancelled', cancelReason: 'Unpaid for 30 days' });
      }
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf([shopWithSub]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    expect(await screen.findByText('Pro')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    // adm-21: the prompt input's accessible name is the stable 'Input value'.
    const input = await screen.findByRole('textbox', { name: 'Input value' });
    fireEvent.change(input, { target: { value: 'Unpaid for 30 days' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/subscription/cancel'));
      expect(calls.length).toBe(1);
      expect(String(calls[0][0])).toContain('/admin/shops/shop-1/subscription/cancel');
      expect(JSON.parse(String((calls[0][1] as RequestInit).body))).toEqual({ reason: 'Unpaid for 30 days' });
    });
  });

  it('adm-08 Billing: Cancel subscription is disabled without a cancellable subscription', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) {
        return jsonResponse(200, pageOf([
          {
            id: 'shop-2',
            slug: 'shop-two',
            name: 'Shop Two',
            city: 'Karachi',
            status: 'approved',
            planName: 'None',
            subscriptionCycle: null,
            subscriptionStatus: null,
            suspendedReason: null,
            createdAt: '2026-11-02T00:00:00Z'
          }
        ]));
      }
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });

    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // No jest-dom matchers in this suite — assert the disabled attribute.
    expect((await screen.findByRole('button', { name: 'Cancel subscription' })).hasAttribute('disabled')).toBe(true);
  });

  // adm-10: admin plan CRUD (POST/PATCH /admin/plans + inactive-plan visibility).
  const plansFixture = [
    { id: 'p-1', name: 'Starter', monthlyPricePaisa: 99900, yearlyPricePaisa: 999000, commissionBps: 500, commissionCapPaisa: 50000, limits: { products: 500, staff: 5 }, active: true },
    { id: 'p-2', name: 'Legacy', monthlyPricePaisa: 49900, yearlyPricePaisa: 499000, commissionBps: 0, commissionCapPaisa: null, limits: { products: 50, staff: 1 }, active: false }
  ];

  const billingMock = (overrides?: (input: RequestInfo | URL, init?: RequestInit) => Response | null) =>
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const hit = overrides?.(input, init);
      if (hit) return hit;
      if (url.includes('/admin/plans')) return jsonResponse(200, plansFixture);
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

  it('adm-10: Billing lists inactive plans from /admin/plans and counts only active ones', async () => {
    billingMock();
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // Inactive plan is now visible with its badge.
    expect(await screen.findByText('Legacy')).toBeTruthy();
    expect(screen.getByText('inactive')).toBeTruthy();
    // KPI counts are per-status, not the row count. (adm-20: the warn KPI
    // carries an sr-only "(warning)" cue for screen readers.)
    expect(screen.getByText('Plans active').parentElement?.textContent).toMatch(/^Plans active1$/);
    expect(screen.getByText('Plans inactive').parentElement?.textContent).toMatch(/^Plans inactive1 \(warning\)$/);
    // The console fetches the admin catalogue; the public one is never hit.
    // Precise discriminator: '/api/v1/plans' is not a substring of
    // '/api/v1/admin/plans' (the API base is http://localhost:3000/api/v1).
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/admin/plans'))).toBe(true);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/v1/plans'))).toBe(false);
  });

  it('adm-10: creates a plan through the form with rupee-to-paisa conversion', async () => {
    billingMock((input, init) => {
      const u = String(input);
      if (u.includes('/admin/plans') && init?.method === 'GET') return jsonResponse(200, []);
      if (u.includes('/admin/plans') && init?.method === 'POST') return jsonResponse(201, { id: 'p-new', name: 'Premium' });
      return null;
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    fireEvent.click(await screen.findByRole('button', { name: 'New plan' }));
    fireEvent.change(screen.getByLabelText('Plan name'), { target: { value: 'Premium' } });
    fireEvent.change(screen.getByLabelText('Monthly (Rs)'), { target: { value: '999.50' } });
    fireEvent.change(screen.getByLabelText('Yearly (Rs)'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/plans') && (c[1] as RequestInit).method === 'POST'
      );
      expect(posts.length).toBe(1);
      expect(JSON.parse(String((posts[0][1] as RequestInit).body))).toEqual({
        name: 'Premium',
        monthly_price_paisa: 99950,
        yearly_price_paisa: 999900,
        commission_bps: 0,
        commission_cap_paisa: null,
        limits: { products: 500, staff: 5 },
        active: true
      });
    });
    // Post-save refresh refetches the admin catalogue.
    await waitFor(() => {
      const gets = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/plans') && ((c[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET'
      );
      expect(gets.length).toBeGreaterThanOrEqual(2);
    });
  });

  it('adm-10: edits a plan through the form (PATCH preserves limits)', async () => {
    billingMock();
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    expect(await screen.findByText('Starter')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Edit plan');
    fireEvent.change(screen.getByLabelText('Monthly (Rs)'), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patches = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/plans/p-1') && (c[1] as RequestInit).method === 'PATCH'
      );
      expect(patches.length).toBe(1);
      const body = JSON.parse(String((patches[0][1] as RequestInit).body)) as Record<string, unknown>;
      expect(body.monthly_price_paisa).toBe(120000);
      expect(body.limits).toEqual({ products: 500, staff: 5 });
      expect(body.commission_cap_paisa).toBe(50000);
      expect(body.active).toBe(true);
    });
  });

  it('adm-10: deactivates a plan through the in-app confirm modal', async () => {
    billingMock();
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    expect(await screen.findByText('Starter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(dialog.textContent).toContain('Deactivate "Starter"'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      const patches = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/plans/p-1') && (c[1] as RequestInit).method === 'PATCH'
      );
      expect(patches.length).toBe(1);
      expect(JSON.parse(String((patches[0][1] as RequestInit).body))).toEqual({ active: false });
    });
  });

  it('adm-10: blank required fields are rejected before any request (no silent zeros)', async () => {
    billingMock((input, init) => {
      const u = String(input);
      if (u.includes('/admin/plans') && init?.method === 'GET') return jsonResponse(200, []);
      if (u.includes('/admin/plans') && init?.method === 'POST') return jsonResponse(201, { id: 'p-x' });
      return null;
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    fireEvent.click(await screen.findByRole('button', { name: 'New plan' }));
    // Monthly (Rs) blank → must reject before any POST.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Monthly price is required.');
    // Commission (%) cleared → must reject too (Number('') === 0 trap).
    fireEvent.change(screen.getByLabelText('Monthly (Rs)'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Yearly (Rs)'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('Commission (%)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Commission is required.');
    const posts = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes('/admin/plans') && (c[1] as RequestInit).method === 'POST'
    );
    expect(posts.length).toBe(0);
  });

  it('adm-10: server error keeps the modal open with the message (no lost input)', async () => {
    billingMock((input, init) => {
      const u = String(input);
      if (u.includes('/admin/plans') && init?.method === 'GET') return jsonResponse(200, []);
      if (u.includes('/admin/plans') && init?.method === 'POST') {
        return jsonResponse(400, { code: 'VALIDATION_ERROR', message: 'name is required' });
      }
      return null;
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    fireEvent.click(await screen.findByRole('button', { name: 'New plan' }));
    // Client-side validation passes (valid inputs); the SERVER rejects with
    // a 400, so the modal must stay open showing the server message.
    fireEvent.change(screen.getByLabelText('Plan name'), { target: { value: 'Premium' } });
    fireEvent.change(screen.getByLabelText('Monthly (Rs)'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Yearly (Rs)'), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // Modal stays open with the server message; exactly one POST (no
    // post-failure refresh).
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    const posts = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes('/admin/plans') && (c[1] as RequestInit).method === 'POST'
    );
    expect(posts.length).toBe(1);
    const gets = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes('/admin/plans') && ((c[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET'
    );
    expect(gets.length).toBe(1); // only the initial refresh() fetch
  });

  it('adm-11/adm-09: Shops/Billing MRR + active subs come from /admin/kpis (server-computed)', async () => {
    const periodEnd = '2026-12-15T00:00:00.000Z';
    const shops = [
      { id: 's-1', slug: 'a', name: 'Active Shop', city: '', status: 'approved', planName: 'Pro',
        subscriptionCycle: 'monthly', subscriptionStatus: 'active', subscriptionPeriodEnd: periodEnd,
        mrrPaisa: 499000, suspendedReason: null, createdAt: '2026-11-01T00:00:00Z' },
      { id: 's-2', slug: 'b', name: 'Trial Shop', city: '', status: 'approved', planName: 'Pro',
        subscriptionCycle: 'monthly', subscriptionStatus: 'trial', subscriptionPeriodEnd: null,
        mrrPaisa: 0, suspendedReason: null, createdAt: '2026-11-02T00:00:00Z' }
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf(shops));
      if (url.includes('/admin/plans')) return jsonResponse(200, [{ id: 'p', name: 'Pro', monthlyPricePaisa: 499000, yearlyPricePaisa: 4990000 }]);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 2, approved_shops: 2, pending_shops: 0, suspended_shops: 0, deleted_shops: 0,
          active_subscriptions: 1, mrr_paisa: 499000
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // adm-09: the cards read the SQL aggregate now. The trial shop is excluded
    // server-side -> Rs 4,990.00 (not the old client rule's Rs 9,980.00).
    // AUD-C1-040: money renders through the shared formatPaisa (grouped, 2dp).
    const mrrCard = (await screen.findByText('Subscription MRR')).closest('.kpi-card') as HTMLElement;
    expect(within(mrrCard).getByText('Rs 4,990.00')).toBeTruthy();
    expect(screen.queryByText('Rs 9,980.00')).toBeFalsy();
    // Subscribed shops counts active subscriptions only (1, not the old rule's 2).
    const subsCard = (await screen.findByText('Subscribed shops')).closest('.kpi-card') as HTMLElement;
    expect(within(subsCard).getByText('1')).toBeTruthy();
    // Renewal column renders the period end (AUD-C2-026: PKT format).
    expect(await screen.findByText('15 Dec 2026, 05:00 am PKT')).toBeTruthy();
  });
});

describe('Reports case workflow (adm-16)', () => {
  const baseReport = {
    id: 'r-1', tenantId: 't-1', tenantName: 'Demo', kind: 'dispute' as const, targetType: 'order' as const,
    targetId: 'INV-1', reason: 'Not delivered', status: 'open' as const, resolution: null, outcome: null,
    remedyPaisa: null, reporterName: 'Ali', reporterPhone: '03001112222',
    createdAt: '2026-11-01T00:00:00Z', resolvedAt: null
  };

  it('reports tab shows reporter and posts bulk actions for selected rows', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/reports/bulk')) return jsonResponse(200, { results: [{ id: 'r-1', ok: true }] });
      if (url.includes('/admin/reports')) return jsonResponse(200, { data: [baseReport], meta: { page: 1, page_size: 20, total: 1 } });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('⚖️ Reports'));
    // SYS4-ADM-003: reporter name + phone are bidi-isolated (<bdi>) fragments.
    expect(await screen.findByText('Ali')).toBeTruthy();
    expect(await screen.findByText('03001112222')).toBeTruthy();
    fireEvent.click(await screen.findByLabelText('Select report r-1'));
    fireEvent.click(await screen.findByText('Bulk resolve'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' })); // confirm modal
    fireEvent.click(await screen.findByRole('button', { name: 'OK' })); // prompt modal (note)
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/reports/bulk'));
      expect(calls.length).toBe(1);
      expect(JSON.parse(String((calls[0][1] as RequestInit).body)).ids).toEqual(['r-1']);
    });
  });

  it('case detail renders the order target and rule actions post a ruling', async () => {
    const detail = {
      ...baseReport, id: 'r-2', resolvedByName: null,
      target: {
        targetType: 'order',
        order: {
          id: 'o-1', tenantId: 't-1', number: 'INV-1', status: 'delivered', totalPaisa: 120000, paidPaisa: 120000,
          codFlag: true, trackingNo: null, subtotalPaisa: 120000, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
          customerSnapshot: { name: 'Buyer', phone: '03001112222', address: 'Lahore' },
          timeline: [{ status: 'delivered', at: '2026-11-02T00:00:00Z' }],
          items: [{ id: 'oi-1', variantId: 'v-1', name: 'Shirt', sku: 'SKU-1', qty: 1, unitPricePaisa: 120000, discountPaisa: 0, taxPaisa: 0, status: 'deducted' }],
          payments: [{ id: 'p-1', method: 'cod', amountPaisa: 120000, status: 'paid', gatewayRef: null, capturedAt: null, refunds: [] }],
          saleInvoice: { number: 'INV-1', totalPaisa: 120000, voided: false }, creditNotes: [],
          shop: { id: 't-1', slug: 'demo', name: 'Demo' }, createdAt: '2026-11-01T00:00:00Z'
        }
      },
      history: []
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/reports/r-2/resolve')) return jsonResponse(200, { id: 'r-2', status: 'resolved', outcome: 'ruled_buyer' });
      if (url.includes('/admin/reports/r-2')) return jsonResponse(200, detail);
      // The row must share the detail id so the row click fetches the case.
      if (url.includes('/admin/reports')) return jsonResponse(200, { data: [{ ...baseReport, id: 'r-2' }], meta: { page: 1, page_size: 20, total: 1 } });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('⚖️ Reports'));
    // adm-16 review fix: the row target cell renders 'order #INV-1'.
    fireEvent.click(await screen.findByText('order #INV-1')); // row click opens the detail
    // SYS4-ADM-003: the customer line is bidi-isolated into name/phone/address
    // fragments. Name + address are unique; the phone also appears in the
    // reporter line, so assert the unique fragments only.
    expect(await screen.findByText(/Buyer/)).toBeTruthy();
    expect(await screen.findByText('Lahore')).toBeTruthy();
    expect(await screen.findByText('SKU-1')).toBeTruthy();
    fireEvent.click(await screen.findByText('Rule for buyer'));
    fireEvent.click(await screen.findByRole('button', { name: 'OK' })); // ruling note prompt
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/resolve'));
      expect(calls.length).toBe(1);
      const body = JSON.parse(String((calls[0][1] as RequestInit).body));
      expect(body.ruling).toBe('ruled_buyer');
    });
  });

  it('refund action prompts for PKR and posts amount_paisa to the remedy endpoint', async () => {
    const detail = {
      ...baseReport, id: 'r-3', resolvedByName: null,
      target: {
        targetType: 'order',
        order: {
          id: 'o-3', tenantId: 't-1', number: 'INV-1', status: 'delivered', totalPaisa: 120000, paidPaisa: 120000,
          codFlag: true, trackingNo: null, subtotalPaisa: 120000, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
          customerSnapshot: { name: 'Buyer', phone: '03001112222', address: 'Lahore' },
          timeline: [], items: [], payments: [], saleInvoice: null, creditNotes: [],
          shop: { id: 't-1', slug: 'demo', name: 'Demo' }, createdAt: '2026-11-01T00:00:00Z'
        }
      },
      history: []
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/reports/r-3/remedy')) return jsonResponse(200, { id: 'r-3', status: 'resolved', outcome: 'refunded', remedyPaisa: 50000 });
      if (url.includes('/admin/reports/r-3')) return jsonResponse(200, detail);
      // The row must share the detail id so the row click fetches the case.
      if (url.includes('/admin/reports')) return jsonResponse(200, { data: [{ ...baseReport, id: 'r-3' }], meta: { page: 1, page_size: 20, total: 1 } });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('⚖️ Reports'));
    fireEvent.click(await screen.findByText('order #INV-1'));
    fireEvent.click(await screen.findByText('Refund'));
    // adm-21: the prompt input's accessible name is the stable 'Input value'.
    const input = await screen.findByRole('textbox', { name: 'Input value' });
    fireEvent.change(input, { target: { value: '500' } });
    fireEvent.click(await screen.findByRole('button', { name: 'OK' })); // amount prompt
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' })); // confirm
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/remedy'));
      expect(calls.length).toBe(1);
      expect(JSON.parse(String((calls[0][1] as RequestInit).body)).amount_paisa).toBe(50000);
    });
  });

  describe('PERF-023 shared loaders', () => {
    it('Refresh on the Ops tab issues one /admin/outbox request (shared loader)', async () => {
      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
        if (url.includes('/admin/plans')) return jsonResponse(200, []);
        if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
        if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
        if (url.includes('/admin/kpis')) {
          return jsonResponse(200, { total_shops: 0, approved_shops: 0, pending_shops: 0, suspended_shops: 0, deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0 });
        }
        if (url.includes('/health')) return jsonResponse(200, { status: 'ok', db: 'ok', uptime: 1, env: 'test' });
        throw new Error('unexpected fetch: ' + url);
      });
      const outboxGets = () =>
        fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/outbox') && !String(c[0]).includes('/retry'));
      render(<App />);
      fireEvent.click(await screen.findByText('📈 Ops'));
      await screen.findByText(/uptime 1s/); // health loaded -> ops tab settled
      await waitFor(() => expect(outboxGets().length).toBe(2)); // mount refresh + tab switch
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(outboxGets().length).toBe(3)); // exactly ONE new request
      await new Promise((r) => setTimeout(r, 50)); // settle guard: no hidden duplicate
      expect(outboxGets().length).toBe(3);
    });

    it('refresh fires shops/plans/audit-log in parallel and still surfaces a shops failure', async () => {
      let resolveShops!: (r: Response) => void;
      fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/admin/shops')) return new Promise<Response>((res) => { resolveShops = res; });
        if (url.includes('/admin/plans')) return jsonResponse(200, []);
        if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
        if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
        throw new Error('unexpected fetch: ' + url);
      });
      render(<App />);
      // plans + audit-log must be requested while shops is still pending —
      // impossible under the old serial awaits.
      await waitFor(() => {
        const urls = fetchMock.mock.calls.map((c) => String(c[0]));
        expect(urls.some((u) => u.includes('/admin/plans'))).toBe(true);
        expect(urls.some((u) => u.includes('/admin/audit-log'))).toBe(true);
      });
      resolveShops(jsonResponse(500, { message: 'shops exploded' }));
      expect(await screen.findByText(/shops exploded/)).toBeTruthy(); // allSettled error path
    });
  });
});

describe('adm-13/14/21 UX + a11y', () => {
  const shopFixture = (overrides: Record<string, unknown> = {}) => ({
    id: 'shop-1',
    slug: 'shop-one',
    name: 'Shop One',
    city: 'Lahore',
    status: 'pending',
    planName: 'Pro',
    subscriptionCycle: null,
    subscriptionStatus: null,
    suspendedReason: null,
    createdAt: '2026-11-01T00:00:00Z',
    ...overrides
  });

  const shopsMock = (shops: unknown[], impl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/shops') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, pageOf(shops));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (impl) return impl(input, init);
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

  it('adm-14: suspend with an empty reason is rejected before any POST', async () => {
    shopsMock([shopFixture({ status: 'approved' })]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    // The prompt is empty; submitting must reject instead of suspending.
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    expect(await screen.findByText(/A suspension reason is required\./)).toBeTruthy();
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/suspend'));
    expect(posts.length).toBe(0);
  });

  it('adm-14: approving requires confirmation; cancelling issues no POST', async () => {
    shopsMock([shopFixture()]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Approve shop "Shop One"');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/approve'));
    expect(posts.length).toBe(0);
  });

  it('adm-14: action buttons show Working… and disable while the POST is in flight', async () => {
    let resolveApprove!: (r: Response) => void;
    shopsMock([shopFixture()], async (input, init) => {
      const url = String(input);
      if (url.includes('/admin/shops/shop-1/approve') && init?.method === 'POST') {
        return new Promise<Response>((res) => { resolveApprove = res; });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    // Every action button for the shop flips to a disabled Working… label.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Working…' }).length).toBeGreaterThan(0));
    for (const b of screen.getAllByRole('button', { name: 'Working…' })) {
      expect(b.hasAttribute('disabled')).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'Open workspace' }).hasAttribute('disabled')).toBe(true);
    resolveApprove(jsonResponse(200, {}));
    await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Working…' }).length).toBe(0));
  });

  it('SYS2-ADM-001: lifecycle buttons are enabled only for the server-accepted source state', async () => {
    shopsMock([
      shopFixture({ id: 'shop-p', name: 'Pending Shop', status: 'pending' }),
      shopFixture({ id: 'shop-a', name: 'Approved Shop', status: 'approved' }),
      shopFixture({ id: 'shop-s', name: 'Suspended Shop', status: 'suspended' }),
      shopFixture({ id: 'shop-d', name: 'Deleted Shop', status: 'deleted' })
    ]);
    render(<App />);
    await screen.findByText('Pending Shop');
    const rowFor = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
    const button = (row: HTMLElement, name: string) =>
      within(row).getByRole('button', { name }) as HTMLButtonElement;

    // pending: Approve + Reject enabled; Suspend (approved-only) disabled.
    const pending = rowFor('Pending Shop');
    expect(button(pending, 'Approve').disabled).toBe(false);
    expect(button(pending, 'Reject').disabled).toBe(false);
    expect(button(pending, 'Suspend').disabled).toBe(true);
    expect(within(pending).queryByRole('button', { name: 'Restore' })).toBeNull();

    // approved: Suspend only; Approve (pending-only) disabled, no Reject.
    const approved = rowFor('Approved Shop');
    expect(button(approved, 'Approve').disabled).toBe(true);
    expect(button(approved, 'Suspend').disabled).toBe(false);
    expect(within(approved).queryByRole('button', { name: 'Reject' })).toBeNull();

    // suspended: Reactivate only.
    const suspended = rowFor('Suspended Shop');
    expect(button(suspended, 'Reactivate').disabled).toBe(false);
    expect(button(suspended, 'Suspend').disabled).toBe(true);

    // deleted: Restore only; Approve/Suspend (wrong source state) disabled.
    const deleted = rowFor('Deleted Shop');
    expect(button(deleted, 'Restore').disabled).toBe(false);
    expect(button(deleted, 'Approve').disabled).toBe(true);
    expect(button(deleted, 'Suspend').disabled).toBe(true);
  });

  it('SYS2-ADM-001: Reject POSTs /reject with the reason for a pending shop', async () => {
    let rejectBody: unknown;
    shopsMock([shopFixture()], async (input, init) => {
      const url = String(input);
      if (url.includes('/admin/shops/shop-1/reject') && init?.method === 'POST') {
        rejectBody = JSON.parse(String(init.body));
        return jsonResponse(200, {});
      }
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Reject shop "Shop One"');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const input = (await screen.findByRole('textbox', { name: 'Input value' })) as HTMLInputElement;
    // The server default is pre-filled; the operator can override it.
    expect(input.value).toBe('Rejected during onboarding review');
    fireEvent.change(input, { target: { value: 'Spam onboarding' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(rejectBody).toEqual({ reason: 'Spam onboarding' }));
  });

  it('SYS2-ADM-001: Restore POSTs /restore for a deleted shop without prompting', async () => {
    let restored = false;
    shopsMock([shopFixture({ status: 'deleted' })], async (input, init) => {
      const url = String(input);
      if (url.includes('/admin/shops/shop-1/restore') && init?.method === 'POST') {
        restored = true;
        return jsonResponse(200, {});
      }
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Restore shop "Shop One"');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(restored).toBe(true));
    expect(screen.queryByRole('textbox', { name: 'Input value' })).toBeNull();
  });

  it('SYS2-ADM-002: Verify payment names the payment ref in its confirm dialog', async () => {
    const shop = shopFixture({
      status: 'approved',
      subscriptionCycle: 'monthly',
      subscriptionStatus: 'pending_payment'
    });
    const detail = {
      ...shop,
      owner: null,
      counts: { products: 0, orders: 0, invoices: 0, customers: 0 },
      settings: { city: '', phone: '', address: '', tax_classes: [], invoice_prefix: 'INV' },
      subscriptionPaymentRef: 'PAY-XYZ-9',
      subscriptionRequestedAt: '2026-11-21T00:00:00Z'
    };
    let verifyCalls = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/admin/shops/shop-1/subscription/verify') && method === 'POST') {
        verifyCalls += 1;
        return jsonResponse(201, {});
      }
      if (url.includes('/admin/shops/shop-1') && method === 'GET') return jsonResponse(200, detail);
      if (url.includes('/admin/shops') && method === 'GET') return jsonResponse(200, pageOf([shop]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + method);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // The row is enriched from the detail endpoint, so the ref is visible.
    expect(await screen.findByText(/PAY-XYZ-9/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Verify payment' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('PAY-XYZ-9');
    expect(dialog.textContent).toContain('21 Nov 2026, 05:00 am PKT');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(verifyCalls).toBe(1));
  });

  it('adm-12: the subscribe modal requires a reason when replacing an active subscription', async () => {
    const shop = shopFixture({
      status: 'approved',
      subscriptionCycle: 'monthly',
      subscriptionStatus: 'active'
    });
    const plans = [
      { id: 'p-1', name: 'Starter', monthlyPricePaisa: 99900, yearlyPricePaisa: 999000, commissionBps: 0, commissionCapPaisa: null, limits: { products: 500, staff: 5 }, active: true }
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/plans')) return jsonResponse(200, plans);
      if (url.includes('/admin/shops/shop-1/subscribe') && init?.method === 'POST') return jsonResponse(201, { id: 'sub-1', status: 'active' });
      if (url.includes('/admin/shops') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, pageOf([shop]));
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    fireEvent.click(await screen.findByRole('button', { name: 'Subscribe / change plan' }));
    // A form modal, not a free-text plan prompt: plan + cycle selects exist.
    expect(await screen.findByRole('dialog', { name: 'Subscribe Shop One' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Input value' })).toBeNull();
    // Submitting without the required reason is rejected before any POST.
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    expect(await screen.findByText('A cancellation reason for the current subscription is required.')).toBeTruthy();
    const reasonInput = screen.getByLabelText('Cancellation reason for the current subscription (recorded in the audit log)');
    fireEvent.change(reasonInput, { target: { value: 'Upgraded by admin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/shops/shop-1/subscribe') && (c[1] as RequestInit).method === 'POST'
      );
      expect(posts.length).toBe(1);
      expect(JSON.parse(String((posts[0][1] as RequestInit).body))).toEqual({
        plan_id: 'p-1',
        cycle: 'monthly',
        reason: 'Upgraded by admin'
      });
    });
  });

  it('adm-13: an outbox load failure renders an inline error and Retry refetches', async () => {
    let outboxCalls = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/outbox')) {
        outboxCalls += 1;
        // Both the mount refresh and the Outbox-tab refresh fail (the
        // tab click may JOIN the mount request — single-flight PERF-023);
        // only the Retry click's refetch succeeds.
        if (outboxCalls <= 2) return jsonResponse(500, { message: 'outbox down' });
        return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      }
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('📤 Outbox'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Could not load outbox events.');
    const outboxGets = () =>
      fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/outbox') && !String(c[0]).includes('/retry'));
    const before = outboxGets().length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(outboxGets().length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('ADM-004: audit date filters are sent as PKT (UTC+05:00) day boundaries', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 0, approved_shops: 0, pending_shops: 0, suspended_shops: 0, deleted_shops: 0,
          active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    await screen.findByRole('heading', { level: 2, name: 'Shops' });
    fireEvent.change(screen.getByLabelText('Audit from date'), { target: { value: '2026-11-30' } });
    fireEvent.change(screen.getByLabelText('Audit to date'), { target: { value: '2026-11-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      const urls = fetchMock.mock.calls
        .map((c) => new URL(String(c[0])))
        .filter((u) => u.pathname.includes('/admin/audit-log') && u.searchParams.has('from'));
      expect(urls.length).toBeGreaterThan(0);
      const last = urls[urls.length - 1];
      // PKT midnight 30 Nov = 29 Nov 19:00Z; PKT end of day = 18:59:59.999Z.
      expect(last.searchParams.get('from')).toBe('2026-11-29T19:00:00.000Z');
      expect(last.searchParams.get('to')).toBe('2026-11-30T18:59:59.999Z');
    });
  });

  it('ADM-005: Retry is disabled for processing outbox events and enabled for failed/dead', async () => {
    const outbox = {
      stats: [
        { status: 'failed', n: 1 },
        { status: 'processing', n: 1 }
      ],
      stuck: 1,
      recent: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          tenantId: '22222222-2222-4222-8222-222222222222',
          kind: 'sms',
          status: 'processing',
          attempts: 1,
          lastError: null,
          nextAttemptAt: '2026-11-30T10:00:00Z',
          createdAt: '2026-11-30T09:58:00Z'
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          tenantId: '22222222-2222-4222-8222-222222222222',
          kind: 'webhook',
          status: 'failed',
          attempts: 3,
          lastError: 'HTTP 500',
          nextAttemptAt: '2026-11-30T10:05:00Z',
          createdAt: '2026-11-30T09:50:00Z'
        }
      ]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/outbox/') && url.includes('/retry')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/outbox')) return jsonResponse(200, outbox);
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('📤 Outbox'));
    const processingRow = (await screen.findByText('sms')).closest('tr')!;
    const failedRow = screen.getByText('webhook').closest('tr')!;
    const processingRetry = within(processingRow).getByRole('button', { name: 'Retry' }) as HTMLButtonElement;
    const failedRetry = within(failedRow).getByRole('button', { name: 'Retry' }) as HTMLButtonElement;
    expect(processingRetry.disabled).toBe(true);
    expect(failedRetry.disabled).toBe(false);
    fireEvent.click(processingRetry);
    // The guard also holds at the handler level — no retry POST is fired.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/retry'))).toBe(false);
    fireEvent.click(failedRetry);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/admin/outbox/33333333-3333-4333-8333-333333333333/retry'))).toBe(true)
    );
  });

  it('UX-019: outbox/ops rows identify the shop by name and slug from the shops map', async () => {
    const shop = {
      id: '22222222-2222-4222-8222-222222222222',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      planName: 'Pro',
      suspendedReason: null,
      createdAt: '2026-11-01T00:00:00Z'
    };
    const outbox = {
      stats: [],
      stuck: 0,
      recent: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          tenantId: shop.id,
          kind: 'sms',
          status: 'failed',
          attempts: 1,
          lastError: null,
          nextAttemptAt: '2026-11-30T10:00:00Z',
          createdAt: '2026-11-30T09:58:00Z'
        }
      ]
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/outbox')) return jsonResponse(200, outbox);
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf([shop]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 1, approved_shops: 1, pending_shops: 0, suspended_shops: 0, deleted_shops: 0,
          active_subscriptions: 0, mrr_paisa: 0
        });
      }
      if (url.includes('/health')) return jsonResponse(200, { status: 'ok', db: 'ok' });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    await screen.findByRole('heading', { level: 2, name: 'Shops' });
    fireEvent.click(await screen.findByText('📤 Outbox'));
    expect(await screen.findAllByText('Demo Clothing Store')).toBeTruthy();
    expect(screen.getAllByText('/demo-shop').length).toBeGreaterThan(0);
    expect(screen.queryByText(/22222222…/)).toBeNull();

    fireEvent.click(screen.getByText('📈 Ops'));
    // Ops renders the same labelled row (plus its own health panel).
    expect(await screen.findByText('API health')).toBeTruthy();
    expect(screen.getAllByText('Demo Clothing Store').length).toBeGreaterThan(0);
  });

  it('UX-019: a failed workspace detail load shows an inline Retry that refetches', async () => {
    const shop = {
      id: 'shop-1',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      planName: 'Pro',
      suspendedReason: null,
      createdAt: '2026-11-01T00:00:00Z'
    };
    const detail = {
      ...shop,
      tenantId: '11111111-1111-4111-8111-111111111111',
      planId: null,
      owner: { name: 'Ayesha Owner', phone: '+923001112222', email: null },
      counts: { products: 2, orders: 3, invoices: 3, customers: 1 },
      settings: { city: 'Lahore', phone: '', address: '', tax_classes: [], invoice_prefix: 'INV' }
    };
    let detailAttempts = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/admin/shops/shop-1/support-session') && method === 'POST') {
        return jsonResponse(201, { code: 'aabbccddeeff00112233445566778899', expires_in: 120 });
      }
      if (url.includes('/admin/shops/shop-1') && method === 'GET') {
        detailAttempts += 1;
        if (detailAttempts === 1) return jsonResponse(500, { message: 'detail boom' });
        return jsonResponse(200, detail);
      }
      if (url.includes('/admin/shops') && method === 'GET') return jsonResponse(200, pageOf([shop]));
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + method);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('Open workspace'));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Input value' }), {
      target: { value: 'Dispute investigation' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    const detailAlert = (await screen.findByText('Could not load shop details.')).closest('p')!;
    fireEvent.click(within(detailAlert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Ayesha Owner/)).toBeTruthy();
    expect(await screen.findByText(/\+923001112222/)).toBeTruthy();
  });

  it('adm-13: the shops tab shows "No shops yet." only after loading settles', async () => {
    let resolveShops!: (r: Response) => void;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return new Promise<Response>((res) => { resolveShops = res; });
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    expect(await screen.findByText('Loading shops…')).toBeTruthy();
    expect(screen.queryByText('No shops yet.')).toBeNull();
    resolveShops(jsonResponse(200, emptyPage()));
    expect(await screen.findByText('No shops yet.')).toBeTruthy();
    expect(screen.queryByText('Loading shops…')).toBeNull();
  });

  it('adm-13: the error banner no longer hardcodes a port', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(500, { message: 'boom' });
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('boom');
    expect(screen.getByRole('alert').textContent).not.toContain('port 3000');
  });

  it('adm-21: modal focus is trapped, Escape cancels, and focus restores to the trigger', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/users') && (!init || init.method === undefined || init.method === 'GET')) {
        return jsonResponse(200, { data: [adminUser], meta: { page: 1, page_size: 20, total: 1 } });
      }
      if (url.includes('/admin/users/u-1/status')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('👥 Users'));
    const blockBtn = await screen.findByText('Block');
    blockBtn.focus();
    fireEvent.click(blockBtn);
    const dialog = await screen.findByRole('alertdialog');
    // Focus lands inside the dialog (first control).
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Tab on the last control wraps to the first.
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    confirm.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    // Escape cancels and restores focus to the trigger.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.activeElement).toBe(blockBtn);
  });
});

describe('Phase 6 adm-09/adm-15/adm-19 console wiring', () => {
  const shopRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'shop-1',
    slug: 'shop-one',
    name: 'Pending Shop',
    city: 'Lahore',
    status: 'pending',
    planName: 'None',
    subscriptionCycle: null,
    subscriptionStatus: null,
    suspendedReason: null,
    createdAt: '2026-11-01T00:00:00Z',
    ...overrides
  });

  it('adm-09: shops status/search filters reach the API and Load more appends the next keyset page', async () => {
    const second = shopRow({ id: 'shop-2', slug: 'shop-two', name: 'Second Shop', status: 'approved' });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 2, approved_shops: 1, pending_shops: 1, suspended_shops: 0,
          deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0
        });
      }
      if (url.includes('/admin/shops')) {
        if (url.includes('cursor=c1')) return jsonResponse(200, pageOf([second]));
        return jsonResponse(200, { data: [shopRow()], meta: { next_cursor: 'c1', has_more: true, total: 2 } });
      }
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);

    expect(await screen.findByText('Pending Shop')).toBeTruthy();
    // The KPI cards read /admin/kpis and the truncation label names the range.
    expect((await screen.findByText('Total shops')).parentElement?.textContent).toMatch(/Total shops2$/);
    expect(screen.getByText(/Showing first 1 of 2/)).toBeTruthy();

    // Search is debounced and sent as q=.
    fireEvent.change(screen.getByLabelText('Search shops'), { target: { value: 'pend' } });
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('q=pend'))).toBe(true));

    // Status tab maps to status= (and the count comes from the kpis aggregate).
    fireEvent.click(screen.getByRole('button', { name: 'Pending (1)' }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('status=pending'))).toBe(true));

    // Load more sends the returned cursor and appends the page.
    const loadMore = await screen.findByRole('button', { name: 'Load more' });
    fireEvent.click(loadMore);
    expect(await screen.findByText('Second Shop')).toBeTruthy();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('cursor=c1'))).toBe(true);
  });

  it('adm-15: audit filters apply server-side, actor renders the joined label, and Load more pages', async () => {
    const first = {
      actor: '11111111-1111-4111-8111-111111111111',
      actorLabel: 'Alice Owner · +923001112222',
      tenantId: 't-1',
      tenantName: 'Demo Shop',
      action: 'shop.approve',
      resource: 'shop/t-1',
      reason: 'OK',
      at: '2026-11-01T00:00:00Z',
      before: { status: 'pending' },
      after: { status: 'approved' }
    };
    const second = { ...first, actorLabel: 'Bob Admin', action: 'shop.suspend', at: '2026-10-31T00:00:00Z' };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf([shopRow()]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) {
        if (url.includes('cursor=ac1')) return jsonResponse(200, pageOf([second]));
        if (url.includes('action=shop.approve')) {
          return jsonResponse(200, { data: [first], meta: { next_cursor: 'ac1', has_more: true, total: 5 } });
        }
        return jsonResponse(200, emptyPage());
      }
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 1, approved_shops: 0, pending_shops: 1, suspended_shops: 0,
          deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);

    fireEvent.change(await screen.findByLabelText('Audit action filter'), { target: { value: 'shop.approve' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    // The joined label (not the raw UUID) renders, with the truncation label.
    expect(await screen.findByText('Alice Owner · +923001112222')).toBeTruthy();
    expect(screen.queryByText('11111111-1111-4111-8111-111111111111')).toBeNull();
    expect(screen.getByText(/Showing first 1 of 5 — narrow the filters or export CSV/)).toBeTruthy();
    // The per-row expander exposes the before/after diff.
    expect(screen.getAllByText('Diff').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Bob Admin')).toBeTruthy();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('cursor=ac1'))).toBe(true);
  });

  it('adm-19: settings render typed controls from the schema and toggle via PATCH', async () => {
    const rows = [
      { key: 'shop.auto_approve', set: false, preview: '••••', type: 'boolean', value: 'false', source: 'schema', doc: 'Auto approve' },
      { key: 'audit.retention_days', set: false, preview: '••••', type: 'integer', value: '730', source: 'schema', doc: 'Retention' },
      { key: 'future.webhook_url', set: false, preview: '••••', type: 'string', source: 'schema', doc: 'Webhook endpoint' },
      { key: 'sms.gateway_url', set: true, preview: '••••4242', type: 'string', reserved: true, source: 'schema', doc: 'SMS endpoint' },
      { key: 'legacy.thing', set: true, preview: '••••', source: 'legacy', legacy: true }
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/platform/settings')) {
        if ((init?.method ?? 'GET') === 'PATCH') return jsonResponse(200, { key: 'shop.auto_approve', set: true, preview: '••••' });
        return jsonResponse(200, rows);
      }
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf([shopRow()]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 1, approved_shops: 0, pending_shops: 1, suspended_shops: 0,
          deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);

    fireEvent.click(await screen.findByText('⚙️ Settings'));
    expect(await screen.findByText(/Secrets \(API keys, tokens\) are rejected here/)).toBeTruthy();

    // Typed controls: boolean toggle, integer input, string (write-only) input.
    const toggle = await screen.findByRole('button', { name: 'Toggle shop.auto_approve' });
    expect(toggle.textContent).toBe('Off');
    expect(screen.getByLabelText('Value for audit.retention_days').getAttribute('placeholder')).toBe('730');
    expect(screen.getByLabelText('Value for future.webhook_url').getAttribute('type')).toBe('password');
    // Reserved keys render read-only: no writable input, no Save/Reset controls.
    expect(screen.getByText('Reserved — not yet wired')).toBeTruthy();
    expect(screen.queryByLabelText('Value for sms.gateway_url')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save sms.gateway_url' })).toBeNull();
    // Legacy keys are read-only-labelled; the raw editor lives behind a disclosure.
    expect(screen.getByText('legacy')).toBeTruthy();
    expect(screen.getByText('Advanced (raw KV)')).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => {
      const patches = fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/platform/settings') && (c[1] as RequestInit)?.method === 'PATCH'
      );
      expect(patches.length).toBe(1);
      expect(JSON.parse(String((patches[0][1] as RequestInit).body))).toEqual({
        key: 'shop.auto_approve',
        value: 'true'
      });
    });
  });

  it('AUD-C1-036: typed Save is disabled for an empty/unchanged draft so clear stays behind Reset', async () => {
    const rows = [
      { key: 'audit.retention_days', set: true, preview: '••••', type: 'integer', value: '730', source: 'schema', doc: 'Retention' },
      { key: 'future.webhook_url', set: true, preview: '••••4242', type: 'string', source: 'schema', doc: 'Webhook endpoint' }
    ];
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/platform/settings')) return jsonResponse(200, rows);
      if (url.includes('/admin/shops')) return jsonResponse(200, pageOf([shopRow()]));
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 1, approved_shops: 1, pending_shops: 0, suspended_shops: 0,
          deleted_shops: 0, active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);

    fireEvent.click(await screen.findByText('⚙️ Settings'));
    const input = (await screen.findByLabelText('Value for audit.retention_days')) as HTMLInputElement;
    const save = screen.getByRole('button', { name: 'Save audit.retention_days' }) as HTMLButtonElement;

    // Untouched (empty) draft can never clear the live setting.
    expect(save.disabled).toBe(true);
    // A new value enables Save.
    fireEvent.change(input, { target: { value: '365' } });
    expect(save.disabled).toBe(false);
    // Whitespace-only is still an empty draft.
    fireEvent.change(input, { target: { value: '   ' } });
    expect(save.disabled).toBe(true);
    // Re-typing the current value is a no-op → disabled.
    fireEvent.change(input, { target: { value: '730' } });
    expect(save.disabled).toBe(true);

    // No accidental PATCH was issued by any of the above.
    expect(
      fetchMock.mock.calls.filter(
        (c) => String(c[0]).includes('/admin/platform/settings') && (c[1] as RequestInit)?.method === 'PATCH'
      ).length
    ).toBe(0);
    // Explicit clear remains available through the confirmed Reset flow.
    expect(screen.getAllByRole('button', { name: 'Reset' }).length).toBe(2);
  });

  it('AUD-C1-039: signing out shows the login card with no bogus 401 error and no tokenless refetch', async () => {
    localStorage.setItem('cm-admin-token', 'stale-token');
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/logout')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/shops')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, emptyPage());
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      if (url.includes('/admin/kpis')) {
        return jsonResponse(200, {
          total_shops: 0, approved_shops: 0, pending_shops: 0, suspended_shops: 0, deleted_shops: 0,
          active_subscriptions: 0, mrr_paisa: 0
        });
      }
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    await screen.findByRole('heading', { level: 2, name: 'Shops' });
    const shopsCallsBefore = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/shops')).length;

    fireEvent.click(screen.getByRole('button', { name: /Sign out \(JWT\)/ }));

    // The login card appears immediately.
    expect(await screen.findByText('Admin OTP + 2FA Sign In')).toBeTruthy();
    // No error banner was painted by a tokenless refresh().
    expect(screen.queryByText(/API error/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // The token was cleared and no extra shops request fired post-sign-out.
    expect(localStorage.getItem('cm-admin-token')).toBeNull();
    const shopsCallsAfter = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/admin/shops')).length;
    expect(shopsCallsAfter).toBe(shopsCallsBefore);
    localStorage.clear();
  });
});
