const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
export const API = metaEnv.VITE_API_URL ?? 'http://localhost:3000/api/v1';
export const DEFAULT_TENANT_ID = '11111111-1111-4111-8111-111111111111';
// Dev identity headers (see tenant.middleware.ts). dash-01: they are only ever
// sent by Vite dev builds; production builds always carry a Bearer JWT instead.
export const HEADERS = { 'Content-Type': 'application/json', 'X-Dev-Tenant-Id': DEFAULT_TENANT_ID, 'X-Dev-User-Id': 'owner-1' };
export const REFRESH_KEY = 'cm-dashboard-refresh';

export function getActiveTenantId(): string {
  if (typeof window !== 'undefined') {
    const token = localStorage.getItem('cm-dashboard-token');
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

export function setAuthToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) localStorage.setItem('cm-dashboard-token', token);
  else localStorage.removeItem('cm-dashboard-token');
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
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(REFRESH_KEY);
}

export function saveSession(accessToken: string, refreshToken: string | null): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem('cm-dashboard-token', accessToken);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  else localStorage.removeItem(REFRESH_KEY);
}

export function clearSession(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('cm-dashboard-token');
  localStorage.removeItem(REFRESH_KEY);
}

/** A session is valid while its access JWT decodes and has not expired (30s skew margin). */
export function isSessionValid(): boolean {
  const token = typeof window !== 'undefined' ? localStorage.getItem('cm-dashboard-token') : null;
  if (!token) return false;
  const payload = decodeJwtPayload(token);
  if (!payload) return false; // malformed/undecodable tokens are not a session
  const exp = typeof payload.exp === 'number' ? payload.exp : undefined;
  return exp === undefined || exp * 1000 > Date.now() + 30_000;
}

let refreshInFlight: Promise<boolean> | null = null;

/** Exchange the stored refresh token for a new access+refresh pair (deduped across callers). */
export function refreshAccessToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const refreshToken = getStoredRefreshToken();
        const accessToken = typeof window !== 'undefined' ? localStorage.getItem('cm-dashboard-token') : null;
        if (!refreshToken) return false;
        const payload = accessToken ? decodeJwtPayload(accessToken) : null;
        const body: Record<string, string> = { refresh_token: refreshToken };
        if (payload && typeof payload.tenant_id === 'string') body.tenant_id = payload.tenant_id;
        const res = await fetch(API + '/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!res.ok) return false;
        const json = (await res.json()) as { access_token?: string; refresh_token?: string };
        if (typeof json.access_token !== 'string') return false;
        saveSession(json.access_token, typeof json.refresh_token === 'string' ? json.refresh_token : refreshToken);
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

/** Revoke the refresh token server-side (best effort) and clear local session state. */
export async function logoutSession(): Promise<void> {
  try {
    const refreshToken = getStoredRefreshToken();
    const accessToken = typeof window !== 'undefined' ? localStorage.getItem('cm-dashboard-token') : null;
    if (accessToken) {
      await fetch(API + '/auth/logout', {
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
    const token = localStorage.getItem('cm-dashboard-token');
    if (token) {
      return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    }
  }
  return HEADERS;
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

export function formatPaisa(paisa: number): string {
  return 'Rs ' + (paisa / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 });
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  const res = await fetch(API + path, {
    method,
    headers: { ...getAuthHeaders(), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json();
  if (!res.ok) {
    const message = typeof json === 'object' && json !== null && 'message' in json ? String((json as { message: unknown }).message) : JSON.stringify(json);
    const err = new Error(message) as Error & { code?: string; status?: number };
    err.status = res.status;
    if (typeof json === 'object' && json !== null && 'code' in json) err.code = String((json as { code: unknown }).code);
    throw err;
  }
  return json as T;
}
