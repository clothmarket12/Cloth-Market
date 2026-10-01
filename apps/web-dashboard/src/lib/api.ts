export const API = 'http://localhost:3000/api/v1';
// Dev identity headers (see tenant.middleware.ts); production uses JWT.
export const HEADERS = { 'Content-Type': 'application/json', 'X-Dev-Tenant-Id': '11111111-1111-4111-8111-111111111111', 'X-Dev-User-Id': 'owner-1' };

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
  variants: Variant[];
}

export interface CartLine {
  variantId: string;
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
}

export interface Order {
  id: string;
  number: string;
  status: string;
  totalPaisa: number;
  paidPaisa: number;
  source: string;
  createdAt: string;
}

export function formatPaisa(paisa: number): string {
  return 'Rs ' + (paisa / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 });
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  const res = await fetch(API + path, {
    method,
    headers: { ...HEADERS, ...extraHeaders },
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
