import { describe, expect, it } from 'vitest';
import {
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
});
