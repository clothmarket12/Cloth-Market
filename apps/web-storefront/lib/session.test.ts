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

// SYS5-WEB-006: the Origin must match the configured public origin
// (NEXT_PUBLIC_SITE_URL via lib/seo), not the raw Host header; the
// attacker-controlled X-Forwarded-Host is honored only under TRUST_PROXY=true.
describe('sameOrigin (SYS5-WEB-006)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const withSiteUrl = async (siteUrl: string) => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', siteUrl);
    vi.resetModules();
    return (await import('./session')).sameOrigin;
  };

  it('allows a missing Origin (non-browser client)', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(sameOrigin(new Request('https://shop.example.com/account/session'))).toBe(true);
  });

  it('accepts an Origin matching the configured public origin even when Host differs', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('https://shop.example.com/account/session', {
          headers: { origin: 'https://shop.example.com', host: 'internal.example:3001' }
        })
      )
    ).toBe(true);
  });

  it('rejects an Origin that matches Host but not the configured public origin', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('https://evil.example.com/account/session', {
          headers: { origin: 'https://evil.example.com', host: 'evil.example.com' }
        })
      )
    ).toBe(false);
  });

  it('rejects a cross-site Origin', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('https://shop.example.com/account/session', {
          headers: { origin: 'https://evil.example.com', host: 'shop.example.com' }
        })
      )
    ).toBe(false);
  });

  it('ignores X-Forwarded-Host by default (TRUST_PROXY off)', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('https://internal/account/session', {
          headers: { origin: 'https://alt.example.com', 'x-forwarded-host': 'alt.example.com' }
        })
      )
    ).toBe(false);
  });

  it('honors X-Forwarded-Host only when TRUST_PROXY=true', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com');
    vi.stubEnv('TRUST_PROXY', 'true');
    vi.resetModules();
    const { sameOrigin } = await import('./session');
    expect(
      sameOrigin(
        new Request('https://internal/account/session', {
          headers: { origin: 'https://alt.example.com', 'x-forwarded-host': 'alt.example.com' }
        })
      )
    ).toBe(true);
    // The first (client-facing) value wins in a proxy chain.
    expect(
      sameOrigin(
        new Request('https://internal/account/session', {
          headers: {
            origin: 'https://alt.example.com',
            'x-forwarded-host': 'alt.example.com, other.proxy.example'
          }
        })
      )
    ).toBe(true);
    // A forwarded host for a different origin is still rejected.
    expect(
      sameOrigin(
        new Request('https://internal/account/session', {
          headers: { origin: 'https://alt.example.com', 'x-forwarded-host': 'evil.example.com' }
        })
      )
    ).toBe(false);
  });

  it('rejects a malformed Origin header', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('https://shop.example.com/account/session', {
          headers: { origin: 'not a url' }
        })
      )
    ).toBe(false);
  });

  it('accepts loopback origins only outside production (unconfigured local dev)', async () => {
    const sameOrigin = await withSiteUrl('https://shop.example.com');
    expect(
      sameOrigin(
        new Request('http://localhost:3001/account/session', {
          headers: { origin: 'http://localhost:3001' }
        })
      )
    ).toBe(true);

    vi.stubEnv('NODE_ENV', 'production');
    expect(
      sameOrigin(
        new Request('http://localhost:3001/account/session', {
          headers: { origin: 'http://localhost:3001' }
        })
      )
    ).toBe(false);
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
