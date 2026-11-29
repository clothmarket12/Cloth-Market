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

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
    expect(await screen.findByRole('heading', { level: 2, name: 'Shops' })).toBeTruthy();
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
      settings: { city: 'Lahore', phone: '', address: '', tax_classes: [], invoice_prefix: 'INV' }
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
      if (url.includes('/admin/shops') && method === 'GET') return jsonResponse(200, [shop]);
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + method);
    });
    // adm-06: deep links are window.open buttons — jsdom has no window.open.
    const openMock = vi.fn();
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
    expect(await screen.findByText(/Ayesha Owner · \+923001112222/)).toBeTruthy();
    expect(await screen.findByText('Products')).toBeTruthy();
    // The scoped token NEVER appears in the console DOM.
    expect(view.container.innerHTML).not.toContain('scoped_token');
    expect(view.container.innerHTML).not.toContain('support_token=');
    expect(supportMints).toBe(1); // the audited mint on workspace open

    // Each deep-link click re-mints a fresh single-use code and opens the
    // dashboard with ?support_code=.
    fireEvent.click(screen.getByRole('button', { name: 'Orders & invoices →' }));
    await waitFor(() => expect(supportMints).toBe(2));
    expect(openMock).toHaveBeenCalledTimes(1);
    const openUrl = String(openMock.mock.calls[0][0]);
    expect(openUrl).toContain('support_code=' + supportCode);
    expect(openUrl).toContain('shop=demo-shop');
    expect(openUrl).toContain('tab=orders');
    expect(openUrl).not.toContain('support_token');

    // Back returns to the shops table.
    fireEvent.click(await screen.findByText('← Back to shops'));
    expect(await screen.findByText('Open workspace')).toBeTruthy();
  });

  it('blocks a user through the in-app confirm modal (no native dialogs)', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/users') && (!init || init.method === undefined || init.method === 'GET')) {
        return jsonResponse(200, { data: [adminUser], meta: { page: 1, page_size: 20, total: 1 } });
      }
      if (url.includes('/admin/users/u-1/status')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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

    // Open the login card, fill the form and trigger sign-in.
    fireEvent.click(await screen.findByRole('button', { name: /Sign in \(JWT/ }));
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops')) return jsonResponse(200, [shopWithSub]);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
        return jsonResponse(200, [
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
        ]);
      }
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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

  it('adm-11 (3.16): Shops/Billing MRR sums server mrrPaisa and counts active subs only', async () => {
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
      if (url.includes('/admin/shops')) return jsonResponse(200, shops);
      if (url.includes('/admin/plans')) return jsonResponse(200, [{ id: 'p', name: 'Pro', monthlyPricePaisa: 499000, yearlyPricePaisa: 4990000 }]);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // The old client rule would add the trial shop -> Rs 9980. Server value
    // only -> Rs 4990. The plans table also renders 'Rs 4990', so scope the
    // assertion to the MRR KPI card.
    const mrrCard = (await screen.findByText('Subscription MRR')).closest('.kpi-card') as HTMLElement;
    expect(within(mrrCard).getByText('Rs 4990')).toBeTruthy();
    expect(screen.queryByText('Rs 9980')).toBeFalsy();
    // Subscribed shops counts active subscriptions only (1, not the old rule's 2).
    const subsCard = (await screen.findByText('Subscribed shops')).closest('.kpi-card') as HTMLElement;
    expect(within(subsCard).getByText('1')).toBeTruthy();
    // Renewal column renders the period end.
    expect(await screen.findByText(new Date(periodEnd).toLocaleDateString())).toBeTruthy();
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('⚖️ Reports'));
    // adm-16 review fix: the reporter cell is one composite text node.
    expect(await screen.findByText('Ali (03001112222)')).toBeTruthy();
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });
    render(<App />);
    fireEvent.click(await screen.findByText('⚖️ Reports'));
    // adm-16 review fix: the row target cell renders 'order #INV-1'.
    fireEvent.click(await screen.findByText('order #INV-1')); // row click opens the detail
    // The customer line is one composite node: 'Customer: Buyer · …'.
    expect(await screen.findByText(/Buyer · 03001112222 · Lahore/)).toBeTruthy();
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
        if (url.includes('/admin/shops')) return jsonResponse(200, []);
        if (url.includes('/admin/plans')) return jsonResponse(200, []);
        if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
        if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, shops);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops') && (init?.method ?? 'GET') === 'GET') return jsonResponse(200, [shop]);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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

  it('adm-13: the shops tab shows "No shops yet." only after loading settles', async () => {
    let resolveShops!: (r: Response) => void;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return new Promise<Response>((res) => { resolveShops = res; });
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });
    render(<App />);
    expect(await screen.findByText('Loading shops…')).toBeTruthy();
    expect(screen.queryByText('No shops yet.')).toBeNull();
    resolveShops(jsonResponse(200, []));
    expect(await screen.findByText('No shops yet.')).toBeTruthy();
    expect(screen.queryByText('Loading shops…')).toBeNull();
  });

  it('adm-13: the error banner no longer hardcodes a port', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/shops')) return jsonResponse(500, { message: 'boom' });
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/admin/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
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
