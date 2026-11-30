// cms-0xx (security hardening): httpOnly SameSite session cookie via a
// storefront BFF, so the customer JWT never lives in localStorage. Pure,
// node-testable helpers used by the /account BFF route handlers.
import { API_BASE, isTimeoutError, timeoutSignal } from './api';

export const SESSION_COOKIE = 'cm_session';

export function parseSessionToken(request: Request): string | null {
  const cookie = request.headers.get('cookie');
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    // AUD-C3-018: a corrupted/tampered cookie value (e.g. '%zz') makes
    // decodeURIComponent throw URIError, which would 500 every BFF route. Treat
    // an unparseable value as absent (unauthenticated) instead.
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

// Session cookie, no Max-Age — cleared when the browser closes; server-side
// 401 on the 12h token expiry is handled by AccountForm's stale-session path.
export function sessionCookieValue(token: string, isProd: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${isProd ? '; Secure' : ''}`;
}

export function clearSessionCookieValue(isProd: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${isProd ? '; Secure' : ''}; Max-Age=0`;
}

// CSRF belt-and-braces on top of SameSite=Lax for the mutating BFF routes:
// a browser with a mismatched Origin (cross-site form POST) is rejected. A
// missing Origin (non-browser client) is allowed — SameSite=Lax already
// blocks cross-site cookies there.
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const host = request.headers.get('host') ?? '';
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Forward a storefront BFF call to the API. `token` becomes Authorization
// Bearer; the incoming X-Forwarded-For is preserved so the API's per-IP
// rate-limit buckets stay per-browser instead of collapsing onto the
// storefront server (effective when the API runs TRUST_PROXY=true).
//
// AUD-C2-015: every BFF route handler funnels through this single choke point,
// so the 5s TTFB budget lives here. Without it a stalled API would hold the
// route-handler slot for undici's ~300s headersTimeout. timeoutSignal()
// composes the caller's signal (if any) with our own deadline, so neither
// abort source cancels the other. A timeout is degraded to a 504 JSON body
// that the route handlers can forward, instead of throwing out of the handler.
export async function apiRequest(
  path: string,
  init: RequestInit,
  opts?: { token?: string; incoming?: Request }
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (opts?.token) headers.set('Authorization', 'Bearer ' + opts.token);
  if (opts?.incoming) {
    const xff = opts.incoming.headers.get('x-forwarded-for');
    if (xff) headers.set('x-forwarded-for', xff);
  }
  try {
    return await fetch(API_BASE + path, {
      ...init,
      headers,
      cache: 'no-store',
      signal: timeoutSignal(init.signal)
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      return new Response(JSON.stringify({ message: 'Upstream timeout' }), {
        status: 504,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    throw err;
  }
}
