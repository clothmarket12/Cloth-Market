// adm-03: platform-admin session lifecycle for the web-admin console.
// Persists the rotating refresh token, retries an expired access token exactly
// once through POST /auth/refresh (single-flight), and hands the UI an
// explicit re-auth signal when the refresh fails. Mirrors the house pattern in
// apps/web-dashboard/src/lib/api.ts but for the admin token pair (no tenant
// claim on platform-admin JWTs).
import { safeSessionStorageGet, safeSessionStorageRemove, safeSessionStorageSet, safeStorageGet, safeStorageRemove, safeStorageSet } from './safeStorage';

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
// SYS2-ADM-003 (same treatment as support-session.ts): a PRODUCTION bundle
// must never carry the localhost API fallback — release.yml's bundle gate
// greps the built dist for it. Dev/test keep the default so the console
// stays runnable without env; a production build takes the origin ONLY from
// the build-time VITE_API_URL.
export const API = (
  metaEnv.VITE_API_URL ?? (import.meta.env.PROD ? '' : 'http://localhost:3000/api/v1')
).replace(/\/$/, '');

export const ADMIN_TOKEN_KEY = 'cm-admin-token';
// SYS4-SEC-004: the refresh token is the long-lived credential; it is stored in
// sessionStorage (per-tab, cleared on tab close) rather than persistent
// localStorage, so a stolen 7-day credential does not survive a browser
// restart. The short-lived access token stays in localStorage for the boot gate.
export const ADMIN_REFRESH_KEY = 'cm-admin-refresh';

// adm-03: API errors expose the RFC 7807 problem body (status + code +
// message) instead of the old stringified JSON blob, so call sites can show
// the human message and branch on the machine code.
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    super(b && typeof b.message === 'string' ? (b.message as string) : 'HTTP ' + status);
    this.name = 'ApiError';
    this.status = status;
    this.code = b && typeof b.code === 'string' ? (b.code as string) : undefined;
    this.body = body;
  }
}

export function buildAdminHeaders(
  isDev: boolean = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true
): Record<string, string> {
  // AUD-C3-027: guarded storage read (blocked storage degrades to dev headers).
  const token = safeStorageGet(ADMIN_TOKEN_KEY);
  if (token) {
    return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
  }
  // SYS3-ADM-001: dev identity headers only ever leave DEV builds — a
  // production bundle without a JWT sends Content-Type only (matching
  // web-dashboard's getAuthHeaders), so prod traffic never carries the
  // misleading X-Dev-User-Id marker. `isDev` is a parameter (defaulting to the
  // Vite DEV flag) so the production branch is directly unit-testable.
  return isDev
    ? { 'Content-Type': 'application/json', 'X-Dev-User-Id': 'admin-1' }
    : { 'Content-Type': 'application/json' };
}

export function getStoredAdminRefresh(): string | null {
  return safeSessionStorageGet(ADMIN_REFRESH_KEY);
}

// SYS4-ADM-002: the platform-admin access JWT carries `sub` = the caller's user
// UUID (tenant.middleware.ts sets ctx.userId from payload.sub). Decoding it lets
// the Users tab recognize the operator's own row and disable the self-block
// button that the server rejects with CANNOT_BLOCK_SELF.
export function getStoredAdminUserId(): string | null {
  const token = safeStorageGet(ADMIN_TOKEN_KEY);
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: unknown;
    };
    return typeof payload.sub === 'string' && payload.sub !== '' ? payload.sub : null;
  } catch {
    return null;
  }
}

export function saveAdminSession(accessToken: string, refreshToken: string | null): void {
  // AUD-C3-027: guarded storage writes; SYS4-SEC-004: the refresh token is
  // session-scoped (see ADMIN_REFRESH_KEY note).
  safeStorageSet(ADMIN_TOKEN_KEY, accessToken);
  if (refreshToken) safeSessionStorageSet(ADMIN_REFRESH_KEY, refreshToken);
  else safeSessionStorageRemove(ADMIN_REFRESH_KEY);
}

export function clearAdminSession(): void {
  safeStorageRemove(ADMIN_TOKEN_KEY);
  safeSessionStorageRemove(ADMIN_REFRESH_KEY);
}

// AUD-C1-038: bounded admin requests (mirrors the dashboard's dash-22 20s
// budget). A hung socket must not leave console busy/disabled state stuck —
// one stalled lifecycle POST otherwise disables every shop action forever.
export const REQUEST_TIMEOUT_MS = 20_000;

/** AUD-C1-038: a request that exceeded REQUEST_TIMEOUT_MS. The message is
 *  shown verbatim by the tabs' catch blocks, so it must be human-readable. */
export class RequestTimeoutError extends Error {
  readonly code = 'TIMEOUT';
  constructor() {
    super('Request timed out after 20 seconds. Check your connection and try again.');
    this.name = 'RequestTimeoutError';
  }
}

function isAbortError(e: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && e instanceof DOMException && e.name === 'AbortError') ||
    (e instanceof Error && e.name === 'AbortError')
  );
}

/** AUD-C1-038: map AbortError to the clear timeout message; rethrow the rest. */
function mapAbort(e: unknown): unknown {
  return isAbortError(e) ? new RequestTimeoutError() : e;
}

/** AUD-C2-024: bounded fetch for raw call sites (CSV blob export, health probe)
 *  that bypass fetchWithRefresh — same 20s budget, and an aborted socket is
 *  mapped to the clear RequestTimeoutError so callers' busy flags always clear. */
export async function boundedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, { ...(init ?? {}), signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (e) {
    throw mapAbort(e);
  }
}

let sessionExpiredHandler: (() => void) | null = null;
/** adm-03: the App registers a handler that re-auths (clears state -> login). */
export function setSessionExpiredHandler(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

function notifySessionExpired(): void {
  clearAdminSession();
  if (sessionExpiredHandler) {
    try {
      sessionExpiredHandler();
    } catch {
      /* UI handler must not break the failing request */
    }
  }
}

// The server rotates refresh tokens (each exchange revokes the old one), so
// concurrent 401s must share ONE in-flight POST /auth/refresh.
let refreshInFlight: Promise<boolean> | null = null;

// AUD-C4-026 / SYS4-SEC-004: the refresh token now lives in sessionStorage
// (per-tab), so two tabs no longer share it. The Web Locks serialization below
// is retained as defense-in-depth: it dedupes concurrent 401s within a tab and
// re-reads the token INSIDE the lock so a queued rotation adopts the winner's
// fresh token. The fallback (no Locks API) keeps per-tab single-flight
// semantics; it is storage-free and safe in private/insecure contexts.
async function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks && typeof locks.request === 'function') {
    return locks.request('cm-admin-refresh', fn);
  }
  return fn();
}

async function runRefresh(): Promise<boolean> {
  try {
    return await withRefreshLock(async () => {
      const refreshToken = getStoredAdminRefresh();
      if (!refreshToken) return false;
      const res = await fetch(API + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
        // AUD-C1-038: a stalled refresh would pin refreshInFlight (and any
        // 401 replay awaiting it) forever — bound it like every other call.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!res.ok) return false;
      const json = (await res.json()) as { access_token?: string; refresh_token?: string };
      if (typeof json.access_token !== 'string') return false;
      saveAdminSession(
        json.access_token,
        typeof json.refresh_token === 'string' ? json.refresh_token : refreshToken
      );
      return true;
    });
  } catch {
    return false;
  }
}

// SYS3-XSYS-001: authenticated blob downloads (audit CSV export) — same
// 401 -> refresh -> replay contract as the dashboard's authenticatedBlobFetch.
export async function authenticatedBlobFetch(path: string): Promise<Response> {
  const doFetch = () => boundedFetch(API + path, { headers: buildAdminHeaders() });
  let res = await doFetch();
  if (res.status === 401 && (await refreshAccessToken())) {
    res = await doFetch();
  }
  return res;
}

export function refreshAccessToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = runRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function logoutAdminSession(): Promise<void> {
  try {
    const accessToken = safeStorageGet(ADMIN_TOKEN_KEY);
    const refreshToken = getStoredAdminRefresh();
    if (accessToken) {
      await fetch(API + '/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
        body: JSON.stringify({ refresh_token: refreshToken ?? '' }),
        // AUD-C1-038: best-effort logout must not hang the sign-out button.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    }
  } catch {
    /* best effort */
  }
  clearAdminSession();
}

/** adm-03: fetch with exactly one refresh-and-replay on an expired session.
 *  AUD-C1-038: every attempt carries AbortSignal.timeout(20s); a timed-out
 *  GET is retried once (idempotent), then the AbortError is mapped to a clear
 *  RequestTimeoutError so the caller's finally block always clears busy state. */
export async function fetchWithRefresh(
  path: string,
  init: RequestInit,
  allowRefresh: boolean
): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const attempt = (overrides?: RequestInit) =>
    fetch(API + path, { ...(overrides ?? init), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  let res: Response;
  try {
    res = await attempt();
  } catch (e) {
    if (method !== 'GET' || !isAbortError(e)) throw mapAbort(e);
    try {
      res = await attempt();
    } catch (e2) {
      throw mapAbort(e2);
    }
  }
  if (!res.ok && res.status === 401 && allowRefresh && (await refreshAccessToken())) {
    // Rebuild headers with the fresh token for the replay.
    const headers = new Headers(init.headers ?? {});
    const token = safeStorageGet(ADMIN_TOKEN_KEY);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    let retry: Response;
    try {
      retry = await attempt({ ...init, headers });
    } catch (e) {
      throw mapAbort(e);
    }
    if (retry.status === 401) notifySessionExpired();
    return retry;
  }
  if (res.status === 401 && allowRefresh) notifySessionExpired();
  return res;
}
