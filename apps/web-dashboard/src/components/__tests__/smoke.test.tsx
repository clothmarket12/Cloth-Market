// Frontend smoke tests for web-dashboard (cycle-5: core UI components).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import NotificationBell from '../NotificationBell';
import PlanPill from '../PlanPill';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const fetchMock = vi.fn();

// cs-06: PlanPill reads getSessionRole() — an owner token keeps the pill
// interactive (the legacy billing flows click it).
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
  setRoleToken('owner');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

function renderWithI18n(ui: ReactElement): void {
  render(<I18nProvider>{ui}</I18nProvider>);
}

describe('PlanPill (billing)', () => {
  it('renders the pill and falls back to "No active plan" when there is no subscription', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) {
        return jsonResponse(404, { code: 'NO_SUBSCRIPTION', message: 'No subscription' });
      }
      if (url.includes('/plans')) return jsonResponse(200, []);
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<PlanPill />);

    expect(await screen.findByRole('button', { name: 'Plan and billing' })).toBeTruthy();
    expect(await screen.findByText('No active plan')).toBeTruthy();
  });

  it('opens the upgrade dialog listing fetched plans', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) {
        return jsonResponse(404, { code: 'NO_SUBSCRIPTION', message: 'No subscription' });
      }
      if (url.includes('/plans')) {
        return jsonResponse(200, [
          {
            id: '10000000-0000-4000-8000-000000000001',
            name: 'Free Trial',
            monthlyPricePaisa: 0,
            yearlyPricePaisa: 0,
            limits: { products: 50, staff: 1 },
            active: true
          }
        ]);
      }
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<PlanPill />);

    const pill = await screen.findByRole('button', { name: 'Plan and billing' });
    fireEvent.click(pill);
    expect(await screen.findByText('Free Trial')).toBeTruthy();
  });

  it('requires a payment reference before requesting a paid plan and maps 402 to actionable copy', async () => {
    const posted: unknown[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) return jsonResponse(404, { code: 'NO_SUBSCRIPTION', message: 'No subscription' });
      if (url.includes('/plans')) {
        return jsonResponse(200, [
          { id: 'p-paid', name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, active: true },
          { id: 'p-free', name: 'Free Trial', monthlyPricePaisa: 0, yearlyPricePaisa: 0, limits: { products: 50, staff: 1 }, active: true }
        ]);
      }
      if (url.includes('/subscriptions/subscribe')) {
        posted.push(JSON.parse(String(init?.body)));
        // dash-08 note: the server no longer emits 402 for paid requests
        // (they capture as pending_payment); this stub exercises the
        // defensive UI copy branch.
        return jsonResponse(402, { code: 'PAYMENT_REQUIRED', message: 'Self-serve paid plan activation is unavailable until gateway verification exists' });
      }
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<PlanPill />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan and billing' }));
    // Plans load asynchronously: wait for the Growth card before clicking.
    await screen.findByText('Growth');
    fireEvent.click(screen.getAllByRole('button', { name: 'Upgrade' })[0]); // Growth (first card, paid)

    expect(await screen.findByText('Payment for Growth')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Submit for activation' })); // invalid ref
    expect(await screen.findByText('Enter a payment reference of at least 4 characters.')).toBeTruthy();
    expect(posted).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Payment reference'), { target: { value: 'ref-1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit for activation' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({ plan_id: 'p-paid', cycle: 'monthly', payment_ref: 'ref-1234' });
    // actionable copy, never the raw server message
    expect(await screen.findByText('This paid plan requires verified payment. Contact support to subscribe.')).toBeTruthy();
  });

  it('confirms before cancelling and posts the reason', async () => {
    const sub = { id: 's1', tenantId: 't', planId: 'p-paid', planName: 'Growth', cycle: 'monthly', status: 'active', currentPeriodEnd: '2030-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' };
    const bodies: unknown[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) return jsonResponse(200, sub);
      if (url.includes('/plans')) return jsonResponse(200, [{ id: 'p-paid', name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, active: true }]);
      if (url.includes('/subscriptions/cancel')) { bodies.push(JSON.parse(String(init?.body))); return jsonResponse(201, { ...sub, status: 'cancelled' }); }
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<PlanPill />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan and billing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    expect(screen.getByText(/Cancel Growth\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ reason: '' });
    expect(await screen.findByText('Growth subscription cancelled.')).toBeTruthy();
  });

  it('switches to the free plan without a payment reference', async () => {
    const sub = { id: 's1', tenantId: 't', planId: 'p-paid', planName: 'Growth', cycle: 'monthly', status: 'active', currentPeriodEnd: '2030-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' };
    const bodies: unknown[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) return jsonResponse(200, sub);
      if (url.includes('/plans')) return jsonResponse(200, [
        { id: 'p-free', name: 'Free Trial', monthlyPricePaisa: 0, yearlyPricePaisa: 0, limits: { products: 50, staff: 1 }, active: true },
        { id: 'p-paid', name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, active: true }
      ]);
      if (url.includes('/subscriptions/subscribe')) { bodies.push(JSON.parse(String(init?.body))); return jsonResponse(201, { ...sub, planId: 'p-free', planName: 'Free Trial', status: 'active' }); }
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<PlanPill />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan and billing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ plan_id: 'p-free', cycle: 'monthly' });
    expect(await screen.findByText('Free Trial plan activated.')).toBeTruthy();
  });

  it('shows the pending-verification state from /subscriptions/me', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) {
        return jsonResponse(200, { id: 's1', tenantId: 't', planId: 'p-paid', planName: 'Growth', cycle: 'monthly', status: 'pending_payment', paymentRef: 'ref-1', currentPeriodEnd: '2030-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderWithI18n(<PlanPill />);
    expect(await screen.findByText('Payment pending')).toBeTruthy();
    expect(screen.getByText('Awaiting payment verification')).toBeTruthy();
  });

  it('cs-06: a manager token renders the informational pill with no upgrade dialog on click', async () => {
    setRoleToken('manager');
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/subscriptions/me')) {
        return jsonResponse(404, { code: 'NO_SUBSCRIPTION', message: 'No subscription' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderWithI18n(<PlanPill />);
    const pill = await screen.findByRole('button', { name: 'Plan and billing' });
    expect(await screen.findByText('No active plan')).toBeTruthy();
    fireEvent.click(pill);
    // The dialog must stay closed for non-mutators (no plans fetch, no dialog).
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('NotificationBell (E12)', () => {
  it('shows the unread badge and renders panel items when opened', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 3 });
      if (url.includes('/notifications?limit=20')) {
        return jsonResponse(200, [
          {
            id: 'n1',
            channel: 'inapp',
            template: 'order_placed',
            payload: { order: 'CM-101', total: 250000 },
            status: 'sent',
            readAt: null,
            createdAt: new Date().toISOString()
          },
          {
            id: 'n2',
            channel: 'inapp',
            template: 'low_stock',
            payload: { sku: 'KAM-M-RED' },
            status: 'sent',
            readAt: null,
            createdAt: new Date().toISOString()
          },
          {
            id: 'n3',
            channel: 'inapp',
            template: 'dispute_resolved',
            payload: { target: 'ORD-7', resolution: 'Refund issued' },
            status: 'sent',
            readAt: null,
            createdAt: new Date().toISOString()
          }
        ]);
      }
      if (url.includes('/notifications/')) return jsonResponse(200, { id: 'n1', readAt: null });
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<NotificationBell />);

    const bell = await screen.findByRole('button', { name: 'Notifications' });
    expect(await screen.findByText('3')).toBeTruthy(); // unread badge

    fireEvent.click(bell);
    const panel = await screen.findByRole('dialog');
    await waitFor(() => expect(panel.textContent).toContain('CM-101'));
    await waitFor(() => expect(panel.textContent).toContain('KAM-M-RED'));
    await waitFor(() => expect(panel.textContent).toContain('ORD-7'));
  });
});
