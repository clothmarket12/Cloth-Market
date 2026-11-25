// Smoke test for the web-admin console (cycle-5: frontend coverage).
import { cleanup, render, screen } from '@testing-library/react';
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
});
