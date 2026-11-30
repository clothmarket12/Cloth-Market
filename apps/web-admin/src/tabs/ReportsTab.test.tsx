// AUD-C1-042: opening a report case detail must be keyboard-accessible — the
// Target cell is a real <button>, not a mouse-only row onClick.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
