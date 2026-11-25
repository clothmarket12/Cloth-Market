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

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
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
});

describe('NotificationBell (E12)', () => {
  it('shows the unread badge and renders panel items when opened', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/notifications/unread-count')) return jsonResponse(200, { count: 2 });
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
          }
        ]);
      }
      if (url.includes('/notifications/')) return jsonResponse(200, { id: 'n1', readAt: null });
      throw new Error('unexpected fetch: ' + url);
    });

    renderWithI18n(<NotificationBell />);

    const bell = await screen.findByRole('button', { name: 'Notifications' });
    expect(await screen.findByText('2')).toBeTruthy(); // unread badge

    fireEvent.click(bell);
    const panel = await screen.findByRole('dialog');
    await waitFor(() => expect(panel.textContent).toContain('CM-101'));
    await waitFor(() => expect(panel.textContent).toContain('KAM-M-RED'));
  });
});
