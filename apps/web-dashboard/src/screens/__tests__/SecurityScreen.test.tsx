// dash-06: SecurityScreen tax settings — reads tax_classes from GET /shop/settings,
// validates rows client-side (0..10000 integer bps, unique non-empty codes), and
// PATCHes them back.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import SecurityScreen from '../SecurityScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn();

// cs-06: an owner token so the role-gated panels render (tax/shop saves are
// canMutate-gated; the legacy cases render without a JWT).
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

beforeEach(() => { vi.stubGlobal('fetch', fetchMock); localStorage.clear(); setRoleToken('owner'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); fetchMock.mockReset(); localStorage.clear(); });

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
  render(<I18nProvider><SecurityScreen /></I18nProvider>);
}

describe('SecurityScreen tax settings (dash-06)', () => {
  it('loads tax_classes from GET /shop/settings into editable rows', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }, { code: 'zero', rate_bps: 0 }] });
    renderSecurity();
    const codes = await screen.findAllByLabelText(/Tax class code/i);
    expect(codes.length).toBe(2);
    expect((codes[0] as HTMLInputElement).value).toBe('std');
    const rates = screen.getAllByLabelText(/Rate \(basis points\)/i);
    expect((rates[1] as HTMLInputElement).value).toBe('0');
  });

  it('PATCHes tax_classes with the edited rows on save', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    const codeInput = (await screen.findByLabelText(/Tax class code/i)) as HTMLInputElement;
    const rateInput = screen.getByLabelText(/Rate \(basis points\)/i) as HTMLInputElement;
    fireEvent.change(codeInput, { target: { value: 'std-5' } });
    fireEvent.change(rateInput, { target: { value: '500' } });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
      if (url.includes('/shop/settings') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({ tax_classes: [{ code: 'std-5', rate_bps: 500 }] });
        return jsonResponse(200, { name: 'Demo', tax_classes: body.tax_classes });
      }
      return jsonResponse(200, { name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    });
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/Tax settings saved/i)).toBeTruthy());
  });

  it('blocks save and explains when a rate is outside 0..10000', async () => {
    settingsFetch({ tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    const rateInput = (await screen.findByLabelText(/Rate \(basis points\)/i)) as HTMLInputElement;
    fireEvent.change(rateInput, { target: { value: '15000' } });
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/0 and 10000/i)).toBeTruthy());
    const patches = fetchMock.mock.calls.filter(
      ([input, init]) => String(input).includes('/shop/settings') && (init as RequestInit | undefined)?.method === 'PATCH'
    );
    expect(patches.length).toBe(0);
  });

  it('blocks save on duplicate or empty codes and on empty rates', async () => {
    settingsFetch({ tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    await screen.findByLabelText(/Tax class code/i);
    fireEvent.click(screen.getByRole('button', { name: /Add tax class/i }));
    const codes = screen.getAllByLabelText(/Tax class code/i);
    fireEvent.change(codes[1], { target: { value: 'std' } }); // duplicate
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/unique non-empty code/i)).toBeTruthy());
    const patches = fetchMock.mock.calls.filter(
      ([input, init]) => String(input).includes('/shop/settings') && (init as RequestInit | undefined)?.method === 'PATCH'
    );
    expect(patches.length).toBe(0);
  });

  it('shows an empty list with an Add button when the shop has no classes, then adds a row', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [] });
    renderSecurity();
    await screen.findByText('Tax Settings');
    expect(screen.queryAllByLabelText(/Tax class code/i).length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /Add tax class/i }));
    expect(screen.getAllByLabelText(/Tax class code/i).length).toBe(1);
  });

  it('shows the API error when the server rejects tax_classes', async () => {
    settingsFetch({ tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    await screen.findByLabelText(/Tax class code/i);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/2fa/status')) return jsonResponse(200, { enabled: false });
      if (url.includes('/shop/settings') && init?.method === 'PATCH') {
        return jsonResponse(400, { code: 'INVALID_TAX_CLASSES', message: 'tax_classes must be an array of { code, rate_bps (0..10000) }' });
      }
      return jsonResponse(200, { tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    });
    fireEvent.click(screen.getByRole('button', { name: /Save tax settings/i }));
    await waitFor(() => expect(screen.getByText(/INVALID_TAX_CLASSES/)).toBeTruthy());
  });

  it('cs-06: a manager keeps the PIN panel but loses shop/tax saves', async () => {
    setRoleToken('manager');
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    expect(await screen.findByRole('button', { name: /Save Manager PIN/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save shop settings/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save tax settings/i })).toBeNull();
  });

  it('cs-06: a scoped owner session shows the read-only banner and no mutation panels', async () => {
    setRoleToken('owner', true);
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    await screen.findByText('Read-only support session — changes are disabled.');
    expect(screen.queryByRole('button', { name: /Save Manager PIN/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save shop settings/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Save tax settings/i })).toBeNull();
  });

  it('SYS4-DSH-001 / SYS4-SEC-002: a scoped session hides the 2FA and Merchant Onboarding cards', async () => {
    setRoleToken('owner', true);
    settingsFetch({ name: 'Demo', tax_classes: [{ code: 'std', rate_bps: 1700 }] });
    renderSecurity();
    await screen.findByText('Read-only support session — changes are disabled.');
    // 2FA status/enroll/disable are all scoped-rejected server-side.
    expect(screen.queryByLabelText('Account phone')).toBeNull();
    expect(screen.queryByRole('button', { name: /Enable 2FA/i })).toBeNull();
    // Merchant Onboarding is a real write (POST /shops/register).
    expect(screen.queryByText(/Merchant Onboarding/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Register shop/i })).toBeNull();
  });

  it('SYS4-DSH-001 / SYS4-SEC-002: a normal owner session keeps the 2FA and Merchant Onboarding cards', async () => {
    setRoleToken('owner');
    settingsFetch({ name: 'Demo', tax_classes: [] });
    renderSecurity();
    expect(await screen.findByLabelText('Account phone')).toBeTruthy();
    expect(screen.getByText(/Merchant Onboarding/i)).toBeTruthy();
  });

  it('UX-005: the 2FA phone is the stored session phone, read-only, never the demo number', async () => {
    localStorage.setItem(
      'cm-dashboard-user',
      JSON.stringify({
        id: 'owner-1',
        phone: '03001234567',
        name: 'Owner',
        email: null,
        locale: 'en',
        role: 'owner',
        tenant_id: '11111111-1111-4111-8111-111111111111',
        is_platform_admin: false,
        memberships: []
      })
    );
    settingsFetch({ name: 'Demo', tax_classes: [] });
    renderSecurity();
    const input = (await screen.findByLabelText('Account phone')) as HTMLInputElement;
    expect(input.value).toBe('03001234567');
    expect(input.readOnly).toBe(true);
    expect(screen.queryByDisplayValue('03007778888')).toBeNull();
    await waitFor(() => {
      const status = fetchMock.mock.calls.find((c) => String(c[0]).includes('/auth/2fa/status'));
      expect(status).toBeTruthy();
      expect(String(status![0])).toContain('phone=03001234567');
    });
  });

  it('UX-005: without a stored session the account phone is empty, not the demo number', async () => {
    settingsFetch({ name: 'Demo', tax_classes: [] });
    renderSecurity();
    const input = (await screen.findByLabelText('Account phone')) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.readOnly).toBe(false);
  });
});
