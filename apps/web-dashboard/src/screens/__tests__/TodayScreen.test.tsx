// AUD-C1-046: a failed Today KPI/trend fetch renders inside the normal layout
// (title + error + Retry) instead of replacing the whole screen with a bare
// paragraph, and Retry re-runs the fetch.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import TodayScreen from '../TodayScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const KPIS = {
  salesPaisa: 150000,
  orders: 3,
  avgOrderPaisa: 50000,
  refundsPaisa: 0,
  lowStockCount: 0,
  lowStockItems: [],
  paymentMix: { cash: 150000 }
};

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

describe('TodayScreen error retry (AUD-C1-046)', () => {
  it('keeps the Today layout with a Retry button, then loads the KPIs on retry', async () => {
    let kpiCalls = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/dashboard/kpis')) {
        kpiCalls += 1;
        if (kpiCalls === 1) return jsonResponse(500, { code: 'BOOM', message: 'KPI service unavailable' });
        return jsonResponse(200, KPIS);
      }
      if (url.includes('/reports/sales/trend')) return jsonResponse(200, []);
      if (url.includes('/shop/onboarding')) return jsonResponse(200, { complete: true, steps: [] });
      throw new Error('unexpected fetch: ' + url);
    });

    render(
      <I18nProvider>
        <TodayScreen />
      </I18nProvider>
    );

    // Normal layout is intact: the title renders and the error stays inline.
    expect(await screen.findByRole('heading', { level: 2, name: 'Today' })).toBeTruthy();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('KPI service unavailable');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Sales today')).toBeTruthy();
    // The sales KPI and the payment-mix row both show the formatted total.
    expect(screen.getAllByText('Rs 1,500.00').length).toBeGreaterThan(0);
    expect(kpiCalls).toBe(2);
  });
});
