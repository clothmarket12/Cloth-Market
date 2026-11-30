// AUD-C1-042: opening a report case detail must be keyboard-accessible — the
// Target cell is a real <button>, not a mouse-only row onClick.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ReportsTab from './ReportsTab';
import type { AdminReport } from '../types';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

const REPORT: AdminReport = {
  id: 'aaaaaaaa-1111-4111-8111-111111111111',
  tenantId: '11111111-1111-4111-8111-111111111111',
  tenantName: 'Demo Shop',
  kind: 'dispute',
  targetType: 'order',
  targetId: 'ord-9',
  reason: 'Item not as described',
  status: 'open',
  resolution: null,
  outcome: null,
  remedyPaisa: null,
  reporterName: 'Sana',
  reporterPhone: '03001234567',
  createdAt: '2026-11-20T10:00:00.000Z',
  resolvedAt: null
};

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function renderTab() {
  return render(
    <ReportsTab
      setError={vi.fn()}
      askConfirm={vi.fn(async () => true)}
      askPrompt={vi.fn(async () => '')}
      registerReload={() => () => {}}
    />
  );
}

const DETAIL = {
  ...REPORT,
  resolvedByName: null,
  history: [],
  target: {
    targetType: 'order',
    order: {
      id: 'ord-9',
      tenantId: '11111111-1111-4111-8111-111111111111',
      number: 'ORD-9',
      status: 'delivered',
      source: 'pos',
      subtotalPaisa: 500000,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 500000,
      paidPaisa: 500000,
      codFlag: false,
      trackingNo: null,
      timeline: [],
      customerSnapshot: null,
      items: [],
      payments: [],
      saleInvoice: null,
      creditNotes: [],
      shop: null,
      createdAt: '2026-11-20T10:00:00.000Z'
    }
  }
};

describe('ReportsTab refund money conversion (AUD-C3-026)', () => {
  it('stores a typed 1.005 refund as 101 paisa (half-up, no float drift)', async () => {
    let remedyBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/admin/reports') && url.endsWith('/remedy') && method === 'POST') {
        remedyBody = JSON.parse(String(init?.body));
        return jsonResponse(200, { ok: true });
      }
      if (url.includes('/admin/reports/aaaaaaaa-1111-4111-8111-111111111111')) {
        return jsonResponse(200, DETAIL);
      }
      if (url.includes('/admin/reports')) {
        return jsonResponse(200, { data: [REPORT], meta: { page: 1, page_size: 20, total: 1 } });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    const askPrompt = vi.fn(async (message: string) => (message.includes('Refund amount') ? '1.005' : ''));
    render(
      <ReportsTab
        setError={vi.fn()}
        askConfirm={vi.fn(async () => true)}
        askPrompt={askPrompt}
        registerReload={() => () => {}}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'order #ord-9' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Refund' }));
    await waitFor(() => expect(remedyBody).not.toBeNull());
    // 1.005 * 100 === 100.499... in float (would store 100); string math -> 101.
    expect((remedyBody as unknown as { amount_paisa: number }).amount_paisa).toBe(101);
  });
});

describe('ReportsTab case detail (AUD-C1-042)', () => {
  it('renders the Target cell as a focusable button that opens the case detail', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/reports/aaaaaaaa-1111-4111-8111-111111111111')) {
        return jsonResponse(200, { ...REPORT, resolvedByName: null, target: null, history: [] });
      }
      if (url.includes('/admin/reports')) {
        return jsonResponse(200, { data: [REPORT], meta: { page: 1, page_size: 20, total: 1 } });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderTab();
    const view = await screen.findByRole('button', { name: 'order #ord-9' });
    // A real button is inherently keyboard-focusable.
    expect(view.tagName).toBe('BUTTON');
    view.focus();
    expect(document.activeElement).toBe(view);
    fireEvent.click(view);
    expect(await screen.findByText(/Case aaaaaaaa/)).toBeTruthy();
  });
});
