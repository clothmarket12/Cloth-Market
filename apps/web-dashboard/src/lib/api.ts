import { safeSessionStorageGet, safeSessionStorageRemove, safeSessionStorageSet, safeStorageGet, safeStorageRemove, safeStorageSet } from './safeStorage';

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
export const API = metaEnv.VITE_API_URL ?? 'http://localhost:3000/api/v1';
export const DEFAULT_TENANT_ID = '11111111-1111-4111-8111-111111111111';
// Dev identity headers (see tenant.middleware.ts). dash-01: they are only ever
// sent by Vite dev builds; production builds always carry a Bearer JWT instead.
export const HEADERS = { 'Content-Type': 'application/json', 'X-Dev-Tenant-Id': DEFAULT_TENANT_ID, 'X-Dev-User-Id': 'owner-1' };
// SYS4-SEC-004: the refresh token is the long-lived credential; it is stored in
// sessionStorage (per-tab, cleared on tab close) rather than persistent
// localStorage, so a stolen 7-day credential does not survive a browser restart.
// The short-lived access token stays in localStorage for the boot gate.
export const REFRESH_KEY = 'cm-dashboard-refresh';
export const USER_KEY = 'cm-dashboard-user';

// dash-21: the multi-shop membership contract from POST /auth/otp/verify and
// POST /auth/refresh (camelCase exactly as auth.controller.ts returns it).
export interface TenantMembership {
  tenantId: string;
  role: string;
  tenantName?: string;
  tenantSlug?: string;
}

export interface SessionUser {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  locale: string;
  role: string;
  tenant_id: string | null;
  is_platform_admin: boolean;
  memberships: TenantMembership[];
}

export function getActiveTenantId(): string {
  if (typeof window !== 'undefined') {
    // adm-06: an in-memory support token wins over the stored owner session —
    // support mode must never read the owner's tenant context.
    // AUD-C3-027: guarded storage read (blocked storage degrades to no token).
    const token = getSupportToken() ?? safeStorageGet('cm-dashboard-token');
    if (token) {
      try {
        const parts = token.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { tenant_id?: string };
          if (typeof payload.tenant_id === 'string' && payload.tenant_id) {
            return payload.tenant_id;
          }
        }
      } catch {
        // ignore decode error
      }
    }
  }
  return DEFAULT_TENANT_ID;
}

// adm-06: the support token lives in MODULE MEMORY only — it is never written
// to localStorage, so the owner's stored session stays untouched while a
// support session is active (and never leaks into the next app load).
let supportToken: string | null = null;

export function setSupportToken(token: string): void {
  supportToken = token;
}

export function clearSupportToken(): void {
  supportToken = null;
}

export function getSupportToken(): string | null {
  return supportToken;
}

export function setAuthToken(token: string | null): void {
  // AUD-C3-027: guarded storage writes.
  if (token) safeStorageSet('cm-dashboard-token', token);
  else safeStorageRemove('cm-dashboard-token');
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getStoredRefreshToken(): string | null {
  // AUD-C3-027: guarded storage read; SYS4-SEC-004: session-scoped.
  return safeSessionStorageGet(REFRESH_KEY);
}

export function getStoredUser(): SessionUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionUser;
    if (!parsed || typeof parsed.id !== 'string' || !Array.isArray(parsed.memberships)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * UX-005: the signed-in user's phone for security/PIN prompts. Returns an
 * empty string when no session identity is stored — never a demo number, so
 * a quick Confirm can never target an unrelated demo account.
 */
export function getStoredUserPhone(): string {
  return getStoredUser()?.phone ?? '';
}

export function saveSession(
  accessToken: string,
  refreshToken: string | null,
  user?: SessionUser | null
): void {
  if (typeof window === 'undefined') return;
  // AUD-C3-027: guarded storage writes; SYS4-SEC-004: refresh is session-scoped.
  safeStorageSet('cm-dashboard-token', accessToken);
  if (refreshToken) safeSessionStorageSet(REFRESH_KEY, refreshToken);
  else safeSessionStorageRemove(REFRESH_KEY);
  // dash-21 review fix: an explicit null user argument REMOVES the stored
  // identity (rotation responses without `user` must not leave a stale one).
  if (user) safeStorageSet(USER_KEY, JSON.stringify(user));
  else if (user === null) safeStorageRemove(USER_KEY);
  // dash-03: saving a new session re-arms the once-per-expiry notification.
  expiryNotified = false;
}

export function clearSession(): void {
  if (typeof window === 'undefined') return;
  // AUD-C3-027: guarded storage removals; SYS4-SEC-004: refresh is session-scoped.
  safeStorageRemove('cm-dashboard-token');
  safeSessionStorageRemove(REFRESH_KEY);
  safeStorageRemove(USER_KEY);
}

/** A session is valid while its access JWT decodes and has not expired (30s skew margin). */
export function isSessionValid(): boolean {
  // adm-06: the in-memory support token is the active session when present.
  // AUD-C3-027: guarded storage read (the boot session gate reads this).
  const token = getSupportToken() ?? safeStorageGet('cm-dashboard-token');
  if (!token) return false;
  const payload = decodeJwtPayload(token);
  if (!payload) return false; // malformed/undecodable tokens are not a session
  const exp = typeof payload.exp === 'number' ? payload.exp : undefined;
  return exp === undefined || exp * 1000 > Date.now() + 30_000;
}

let refreshInFlight: Promise<boolean> | null = null;

// AUD-C4-026 / SYS4-SEC-004: the refresh token now lives in sessionStorage
// (per-tab), so two tabs no longer share it. The Web Locks serialization below
// is retained as defense-in-depth: it dedupes concurrent 401s within a tab and
// re-reads the token INSIDE the lock so a queued rotation adopts the winner's
// fresh token instead of replaying a revoked one. The fallback (no Locks API)
// keeps per-tab single-flight behaviour — no storage side effects, so it is
// safe in private or insecure contexts where `navigator.locks` is unavailable.
async function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks && typeof locks.request === 'function') {
    return locks.request('cm-refresh', fn);
  }
  return fn();
}

async function runRefresh(): Promise<boolean> {
  try {
    return await withRefreshLock(async () => {
      const refreshToken = getStoredRefreshToken();
      if (!refreshToken) return false;
      const accessToken = safeStorageGet('cm-dashboard-token');
      const payload = accessToken ? decodeJwtPayload(accessToken) : null;
      const body: Record<string, string> = { refresh_token: refreshToken };
      if (payload && typeof payload.tenant_id === 'string') body.tenant_id = payload.tenant_id;
      const res = await boundedFetch(API + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) return false;
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; user?: SessionUser };
      if (typeof json.access_token !== 'string') return false;
      saveSession(
        json.access_token,
        typeof json.refresh_token === 'string' ? json.refresh_token : refreshToken,
        json.user ?? null
      );
      return true;
    });
  } catch {
    return false;
  }
}

/** Exchange the stored refresh token for a new access+refresh pair (deduped across callers). */
export function refreshAccessToken(): Promise<boolean> {
  // adm-06: a support session NEVER rotates the stored owner session — the
  // scoped token has no refresh pair, and reusing the owner's would leak the
  // owner's identity into the support view.
  if (getSupportToken()) return Promise.resolve(false);
  if (!refreshInFlight) {
    refreshInFlight = runRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/**
 * dash-21: rotate the session into another shop by passing the tenant hint to
 * POST /auth/refresh. The server resolves the hint against the user's ACTIVE
 * memberships only (platform_user_memberships), so a stale/forged hint can
 * never mint a token for a tenant the user does not belong to. On success the
 * rotated tokens + user (with memberships) are persisted and returned.
 * refreshTokenOverride lets the post-verify chooser rotate the FRESH token
 * issued by /auth/otp/verify before anything was persisted.
 */
export async function switchTenant(tenantId: string, refreshTokenOverride?: string): Promise<SessionUser | null> {
  if (refreshInFlight) {
    const ok = await refreshInFlight;
    if (!ok) return null;
  }
  if (!refreshTokenOverride && !getStoredRefreshToken()) return null;
  try {
    // AUD-C5-004/C5-006: the switch rotation consumes the SAME shared
    // single-use refresh token as runRefresh — serialize under the same
    // cross-tab lock and re-read the token INSIDE it, so a queued switch
    // adopts the winner's fresh token instead of replaying a revoked one.
    return await withRefreshLock(async () => {
      const refreshToken = refreshTokenOverride ?? getStoredRefreshToken();
      if (!refreshToken) return null;
      const res = await boundedFetch(API + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken, tenant_id: tenantId })
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { access_token?: string; refresh_token?: string; user?: SessionUser };
      if (typeof json.access_token !== 'string' || !json.user) return null;
      saveSession(
        json.access_token,
        typeof json.refresh_token === 'string' ? json.refresh_token : refreshToken,
        json.user
      );
      return json.user;
    });
  } catch {
    return null;
  }
}

/** Revoke the refresh token server-side (best effort) and clear local session state. */
export async function logoutSession(): Promise<void> {
  try {
    const refreshToken = getStoredRefreshToken();
    const accessToken = safeStorageGet('cm-dashboard-token');
    if (accessToken) {
      await boundedFetch(API + '/auth/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + accessToken
        },
        body: JSON.stringify({ refresh_token: refreshToken ?? '' })
      });
    }
  } catch {
    // best effort — local state is cleared regardless
  }
  clearSession();
}

export function getAuthHeaders(): Record<string, string> {
  if (typeof window !== 'undefined') {
    // adm-06: the in-memory support token takes precedence over the stored
    // owner session for every request made during a support session.
    // AUD-C3-027: guarded storage read.
    const token = getSupportToken() ?? safeStorageGet('cm-dashboard-token');
    if (token) {
      return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    }
  }
  // dash-10 review fix: dev identity headers only ever leave DEV builds —
  // production builds without a JWT send Content-Type only (and the 401 →
  // refresh → replay recovery in callers handles the rest).
  const dev = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;
  return dev ? HEADERS : { 'Content-Type': 'application/json' };
}

export interface Variant {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  stock: number;
  lowStockThreshold: number;
}

export interface Product {
  id: string;
  name: string;
  taxClass?: string;
  categoryId?: string;
  variants: Variant[];
}

export interface CartLine {
  variantId: string;
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
  taxClass?: string;
  maxStock?: number;
}

export interface Order {
  id: string;
  number: string;
  status: string;
  totalPaisa: number;
  paidPaisa: number;
  codFlag?: boolean;
  source: string;
  createdAt: string;
}


// dash-05: shapes for the counter-return lookup flow
// (GET /invoices/:invoiceNoOrId then GET /orders/:orderId).
export interface InvoiceLookup {
  id: string;
  orderId?: string;
  type: 'sale' | 'credit' | 'subscription';
  number: string;
  totalPaisa: number;
  voided: boolean;
  voidReason?: string;
  createdAt: string;
}

export interface OrderLineLookup {
  variantId: string;
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
  discountPaisa?: number;
  taxPaisa?: number;
  status: string;
  returnedQty?: number;
}

export interface OrderLookup {
  id: string;
  number: string;
  status: string;
  subtotalPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
  paidPaisa: number;
  payments: { method: string; amountPaisa: number }[];
  items: OrderLineLookup[];
}

// dash-10: shape of GET /orders/:orderId (the list endpoint serializes the
// same OrderRecord per row, but the drawer re-reads by id so it shows
// post-void/return state). payments override adds the gatewayRef the API
// returns (typeorm orderToRecord maps it).
export interface OrderDetail extends OrderLookup {
  source: string;
  customerSnapshot?: { name?: string; phone?: string; address?: string };
  taxPaisa: number;
  shippingPaisa: number;
  codFlag: boolean;
  loyaltyRedeemedPaisa?: number;
  trackingNo?: string;
  payments: { method: string; amountPaisa: number; gatewayRef?: string }[];
  timeline: { status: string; at: string; by?: string }[];
  createdAt: string;
}
// cs-04: currency rendering reuses the shared integer-math formatter (round,
// sign-before-Rs, manual comma grouping, non-finite guard) instead of a local
// float/Intl copy, so receipts/totals match the storefront and mobile app.
export { formatPaisa } from '@clothmarket/shared';

// dash-03: session-fatal problem codes for the shared helper. Any 401 counts;
// among 403s only revocation/block codes do — ordinary permission 403s (e.g.
// SUPPORT_SESSION_READ_ONLY on a read-only support session) stay inline errors.
const SESSION_FATAL_CODES = new Set(['MEMBERSHIP_REVOKED', 'USER_BLOCKED', 'ADMIN_ACCESS_REVOKED']);

function isSessionFatal(path: string, status: number, code: string | undefined): boolean {
  if (path.startsWith('/auth/')) return false; // login-screen errors surface inline
  // APIDB-019: a wrong shop_register OTP on the Merchant Onboarding form is a
  // 401 business error, not a dead session — it must surface inline.
  if (path === '/shops/register') return false;
  if (status === 401) return true;
  return status === 403 && typeof code === 'string' && SESSION_FATAL_CODES.has(code);
}

function apiError(res: Response, json: unknown): Error & { code?: string; status: number } {
  const message =
    typeof json === 'object' && json !== null && 'message' in json
      ? String((json as { message: unknown }).message)
      : json !== undefined
        ? JSON.stringify(json)
        : res.statusText || 'HTTP ' + res.status;
  const err = new Error(message) as Error & { code?: string; status: number };
  err.status = res.status;
  if (typeof json === 'object' && json !== null && 'code' in json) err.code = String((json as { code: unknown }).code);
  return err;
}

// dash-22: bounded requests — a hung socket must not leave busy states stuck;
// idempotent GETs get exactly one retry on network/timeout failure.
export const REQUEST_TIMEOUT_MS = 20_000;

/** AUD-C2-024: a raw fetch that exceeded REQUEST_TIMEOUT_MS. The message is
 *  human-readable because call-site catch blocks surface it verbatim. */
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

/**
 * AUD-C2-024: bounded fetch for the raw call sites that deliberately bypass
 * api()/fetchJson (auth refresh/logout, tenant switch, support-code exchange,
 * PDF/CSV blob downloads). Applies the same 20s budget and maps an aborted
 * socket to RequestTimeoutError so single-flight guards (refreshInFlight,
 * switchInFlightRef) always unpin and busy flags always clear.
 */
export async function boundedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, { ...(init ?? {}), signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (e) {
    if (isAbortError(e)) throw new RequestTimeoutError();
    throw e;
  }
}

/**
 * SYS3-XSYS-001: authenticated blob download with the same 401 → refresh →
 * replay recovery the shared api() helper gives every other request. A raw
 * <a href> cannot attach the Authorization header, so export/download call
 * sites fetch the blob themselves — but an expired access token (15-min TTL)
 * must not hard-fail the download while the rest of the UI still looks signed
 * in. Mirrors the pattern OrderDetailDrawer.printInvoice already used by hand.
 *
 * `path` is API-relative (e.g. `/reports/sales?format=csv`). The caller owns
 * the response (checks res.ok, reads the blob, surfaces errors inline).
 */
export async function authenticatedBlobFetch(path: string): Promise<Response> {
  // A valid (unexpired) token skips straight to the download; an expired one
  // is transparently exchanged before the first attempt, matching printInvoice.
  if (!isSessionValid()) await refreshAccessToken();
  const doFetch = () => boundedFetch(API + path, { headers: getAuthHeaders() });
  let res = await doFetch();
  if (res.status === 401 && (await refreshAccessToken())) {
    res = await doFetch();
  }
  return res;
}

function networkError(e: unknown): Error & { code: string } {
  const err = new Error('Network request failed') as Error & { code: string };
  err.code = e instanceof DOMException && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK';
  return err;
}

async function fetchJson(
  path: string,
  method: string,
  body: unknown,
  extraHeaders: Record<string, string>
): Promise<{ res: Response; json: unknown }> {
  const doFetch = (signal: AbortSignal) =>
    fetch(API + path, {
      method,
      headers: { ...getAuthHeaders(), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal
    });
  let res: Response;
  try {
    res = await doFetch(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
  } catch (e) {
    if (method !== 'GET') throw networkError(e);
    try {
      res = await doFetch(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
    } catch (e2) {
      throw networkError(e2);
    }
  }
  // dash-22: check res.ok BEFORE parsing; 204/empty/HTML bodies must never
  // throw SyntaxError.
  const text = await res.text();
  let json: unknown;
  if (text !== '') {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { res, json };
}

// dash-03: session-expiry signal. api() fires it once per expiry; App.tsx
// subscribes and flips the shell back to the LoginScreen.
let expiryNotified = false;
const sessionExpiredListeners = new Set<() => void>();

/** Subscribe to the "session cannot be recovered" event; returns an unsubscribe fn. */
export function onSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

/** Clear local tokens and notify subscribers exactly once per expiry. */
export function notifySessionExpired(): void {
  // AUD-C4-023: a 401 during an active support session must NOT wipe the
  // owner's stored session — only the in-memory support token is dropped. The
  // App listener reloads and the stored owner session (if any) resumes on boot.
  const supportActive = getSupportToken() !== null;
  if (!supportActive) clearSession();
  if (expiryNotified) return;
  expiryNotified = true;
  for (const listener of [...sessionExpiredListeners]) {
    try {
      listener();
    } catch {
      // a subscriber crash must not break the failing request
    }
  }
  // The App listener clears the support token and reloads; if no subscriber
  // consumed it (or the reload is a no-op), drop the dead in-memory token so
  // no further request keeps replaying it.
  if (supportActive) clearSupportToken();
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  const first = await fetchJson(path, method, body, extraHeaders);
  if (first.res.ok) return first.json as T;

  const code =
    typeof first.json === 'object' && first.json !== null && 'code' in first.json
      ? String((first.json as { code: unknown }).code)
      : undefined;
  // dash-03: recover once — exchange the refresh token, replay the request
  // with the fresh access token, and only then treat 401/revocation as fatal.
  if (isSessionFatal(path, first.res.status, code) && (await refreshAccessToken())) {
    const retry = await fetchJson(path, method, body, extraHeaders);
    if (retry.res.ok) return retry.json as T;
    const retryCode =
      typeof retry.json === 'object' && retry.json !== null && 'code' in retry.json
        ? String((retry.json as { code: unknown }).code)
        : undefined;
    if (isSessionFatal(path, retry.res.status, retryCode)) notifySessionExpired();
    throw apiError(retry.res, retry.json);
  }
  if (isSessionFatal(path, first.res.status, code)) notifySessionExpired();
  throw apiError(first.res, first.json);
}
