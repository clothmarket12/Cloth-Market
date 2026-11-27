// Smoke test for the web-admin console (cycle-5: frontend coverage).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
      if (url.includes('/plans')) return jsonResponse(200, []);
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

  it('blocks a user through the in-app confirm modal (no native dialogs)', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/users') && (!init || init.method === undefined || init.method === 'GET')) {
        return jsonResponse(200, { data: [adminUser], meta: { page: 1, page_size: 20, total: 1 } });
      }
      if (url.includes('/admin/users/u-1/status')) return jsonResponse(200, { ok: true });
      if (url.includes('/admin/shops')) return jsonResponse(200, []);
      if (url.includes('/plans')) return jsonResponse(200, []);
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
      if (url.includes('/plans')) return jsonResponse(200, []);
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
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    });

    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    expect(await screen.findByText('Pro')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    const input = await screen.findByRole('textbox', { name: /Cancellation reason/ });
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
      if (url.includes('/plans')) return jsonResponse(200, []);
      if (url.includes('/admin/audit-log')) return jsonResponse(200, []);
      if (url.includes('/admin/outbox')) return jsonResponse(200, { stats: [], stuck: 0, recent: [] });
      throw new Error('unexpected fetch: ' + url);
    });

    render(<App />);
    fireEvent.click(await screen.findByText('💳 Billing'));
    // No jest-dom matchers in this suite — assert the disabled attribute.
    expect((await screen.findByRole('button', { name: 'Cancel subscription' })).hasAttribute('disabled')).toBe(true);
  });
});
