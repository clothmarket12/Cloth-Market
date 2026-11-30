import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiRequest,
  clearSessionCookieValue,
  parseSessionToken,
  SESSION_COOKIE,
  sessionCookieValue
} from './session';

describe('session cookie helpers (cms-0xx)', () => {
  it('sessionCookieValue is HttpOnly + SameSite=Lax + Path=/, Secure in prod only', () => {
    const prod = sessionCookieValue('tok123', true);
    expect(prod).toContain(`${SESSION_COOKIE}=tok123`);
    expect(prod).toContain('Path=/');
    expect(prod).toContain('HttpOnly');
    expect(prod).toContain('SameSite=Lax');
    expect(prod).toContain('Secure');
    const dev = sessionCookieValue('tok123', false);
    expect(dev).not.toContain('Secure');
    expect(dev).toContain('HttpOnly');
  });

  it('clearSessionCookieValue expires the cookie with Max-Age=0', () => {
    const clear = clearSessionCookieValue(true);
    expect(clear).toContain(`${SESSION_COOKIE}=;`);
    expect(clear).toContain('Max-Age=0');
    expect(clear).toContain('HttpOnly');
    expect(clear).toContain('SameSite=Lax');
  });

  it('parseSessionToken extracts the token from a multi-cookie header', () => {
    const req = new Request('http://localhost/account/me', {
      headers: { cookie: `a=1; ${SESSION_COOKIE}=tok%2Fabc; b=2` }
    });
    expect(parseSessionToken(req)).toBe('tok/abc');
  });

  it('parseSessionToken returns null when absent or empty', () => {
    expect(parseSessionToken(new Request('http://localhost', { headers: { cookie: 'a=1' } }))).toBeNull();
    expect(parseSessionToken(new Request('http://localhost'))).toBeNull();
    expect(
      parseSessionToken(new Request('http://localhost', { headers: { cookie: `${SESSION_COOKIE}=` } }))
    ).toBeNull();
  });

  // AUD-C3-018: a malformed cookie must not turn every BFF route into a 500.
  it('parseSessionToken treats a malformed percent-encoding as unauthenticated', () => {
    const req = new Request('http://localhost/account/me', {
      headers: { cookie: `${SESSION_COOKIE}=%zz` }
    });
    expect(() => parseSessionToken(req)).not.toThrow();
    expect(parseSessionToken(req)).toBeNull();
  });
});

// AUD-C2-015: the shared BFF fetch helper must carry the 5s deadline and turn
// a timeout into a forwardable 504 instead of hanging the route handler.
describe('apiRequest (AUD-C2-015)', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('forwards headers, bearer token, no-store and a 5s AbortSignal', async () => {
    const ok = new Response('{}', { status: 200 });
    fetchMock.mockResolvedValueOnce(ok);

    const res = await apiRequest(
      '/storefront/me',
      { headers: { 'Content-Type': 'application/json' } },
      { token: 'tok-1' }
    );

    expect(res).toBe(ok);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://localhost:3000/api/v1/storefront/me');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect((init?.headers as Headers).get('authorization')).toBe('Bearer tok-1');
  });

  it('maps a TimeoutError to a 504 JSON body instead of throwing', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));

    const res = await apiRequest('/storefront/me', {});

    expect(res.status).toBe(504);
    await expect(res.json()).resolves.toEqual({ message: 'Upstream timeout' });
  });

  it('rethrows a non-timeout network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(apiRequest('/storefront/me', {})).rejects.toThrow('ECONNREFUSED');
  });
});
