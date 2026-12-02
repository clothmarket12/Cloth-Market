// dash-01: LoginScreen behavior — OTP request, session persistence, error handling.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import LoginScreen from '../LoginScreen';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeJwt(payload: Record<string, unknown>, expOffsetMs: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const body = btoa(JSON.stringify({ ...payload, exp: Math.floor((Date.now() + expOffsetMs) / 1000) }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return header + '.' + body + '.sig';
}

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

function renderLogin(onAuthed = vi.fn()): void {
  render(
    <I18nProvider>
      <LoginScreen onAuthed={onAuthed} />
    </I18nProvider>
  );
}

describe('LoginScreen (dash-01)', () => {
  it('renders the sign-in form with phone input and a disabled Sign in button', () => {
    renderLogin();
    expect(screen.getByText('Sign in to your shop')).toBeTruthy();
    expect(screen.getByLabelText(/Account phone/i)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('requests an OTP and shows the dev code in dev builds', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/otp/request')) {
        const req = JSON.parse(String(init?.body));
        expect(req.phone).toBe('03001234567');
        expect(req.purpose).toBe('login');
        return jsonResponse(200, { expiresIn: 300, devCode: '123456' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderLogin();
    fireEvent.change(screen.getByLabelText(/Account phone/i), { target: { value: '03001234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(screen.getByText('dev code: 123456')).toBeTruthy());
    expect(screen.getByText('Code sent — enter it below.')).toBeTruthy();
  });

  it('persists access+refresh tokens and calls onAuthed on successful verify', async () => {
    const onAuthed = vi.fn();
    const accessToken = makeJwt({ tenant_id: '11111111-1111-4111-8111-111111111111' }, 60_000);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/otp/verify')) {
        return jsonResponse(200, { access_token: accessToken, refresh_token: 'rt-1' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderLogin(onAuthed);
    fireEvent.change(screen.getByLabelText(/Account phone/i), { target: { value: '03001234567' } });
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onAuthed).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem('cm-dashboard-token')).toBe(accessToken);
    expect(sessionStorage.getItem('cm-dashboard-refresh')).toBe('rt-1');
  });

  it('shows the API error code and stays on the form when verify is rejected', async () => {
    const onAuthed = vi.fn();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/otp/verify')) {
        return jsonResponse(401, { code: 'PIN_INVALID', message: 'Invalid code' });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    renderLogin(onAuthed);
    fireEvent.change(screen.getByLabelText(/Account phone/i), { target: { value: '03001234567' } });
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByText(/PIN_INVALID/)).toBeTruthy());
    expect(onAuthed).not.toHaveBeenCalled();
    expect(localStorage.getItem('cm-dashboard-token')).toBeNull();
  });

  it('keeps Sign in disabled until phone and a 6-digit code are present', () => {
    renderLogin();
    const button = () => screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText(/Account phone/i), { target: { value: '03001234567' } });
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: '123' } });
    expect(button().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: '123456' } });
    expect(button().disabled).toBe(false);
  });
});
