const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
export const API = metaEnv.VITE_API_URL ?? 'http://localhost:3000/api/v1';
export const DEFAULT_TENANT_ID = '11111111-1111-4111-8111-111111111111';
// Dev identity headers (see tenant.middleware.ts); production uses JWT stored in localStorage.
export const HEADERS = { 'Content-Type': 'application/json', 'X-Dev-Tenant-Id': DEFAULT_TENANT_ID, 'X-Dev-User-Id': 'owner-1' };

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
