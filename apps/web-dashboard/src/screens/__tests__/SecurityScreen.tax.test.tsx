// qa-07 / adm-23 (6.52): tax-class money fields on the SecurityScreen
// (dash-06 — the tenant tax CRUD lives on SecurityScreen, not SettingsScreen:
// the audit-era anchor predates the move). Basis points are the money field
// here: the save path validates integer 0..10000 bps and round-trips them.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import SecurityScreen from '../SecurityScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn();

function setOwnerToken(): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(
    JSON.stringify({
      tenant_id: '11111111-1111-4111-8111-111111111111',
      sub: 'owner-1',
      role: 'owner',
      exp: Math.floor(Date.now() / 1000) + 3600
    })
  )
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
}

function settingsFetch(settings: Record<string, unknown>): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
    if (url.includes('/shop/settings') && (!init || init.method === undefined || init.method === 'GET')) {
      return jsonResponse(200, settings);
    }
    throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
  });
}

function renderSecurity(): void {
  render(
    <I18nProvider>
      <SecurityScreen />
    </I18nProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  setOwnerToken();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

describe('SecurityScreen tax money fields (qa-07)', () => {
  it('rejects a fractional rate (non-integer basis points) with the whole-number rule and no PATCH', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    const rateInput = (await screen.findByLabelText(/Rate \(basis points\)/i)) as HTMLInputElement;
    fireEvent.change(rateInput, { target: { value: '17.5' } });
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/whole-number rate/)).toBeTruthy());
    const patches = fetchMock.mock.calls.filter(
      ([input, init]) => String(input).includes('/shop/settings') && (init as RequestInit | undefined)?.method === 'PATCH'
    );
    expect(patches.length).toBe(0);
  });

  it('round-trips a valid rate edit through the PATCH and re-renders the saved integer', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    const rateInput = (await screen.findByLabelText(/Rate \(basis points\)/i)) as HTMLInputElement;
    fireEvent.change(rateInput, { target: { value: '0' } });
    let saved: unknown = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
      if (url.includes('/shop/settings') && init?.method === 'PATCH') {
        saved = JSON.parse(String(init.body));
        return jsonResponse(200, { name: 'Demo', tax_classes: saved });
      }
      return jsonResponse(200, { name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    });
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/Tax settings saved/)).toBeTruthy());
    expect(saved).toEqual({ tax_classes: [{ code: 'std', rate_bps: 0 }] });
    // The row re-renders from the saved classes: the numeric money field keeps 0.
    const after = screen.getByLabelText(/Rate \(basis points\)/i) as HTMLInputElement;
    expect(after.value).toBe('0');
  });
});
