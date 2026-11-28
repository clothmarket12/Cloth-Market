import {
  calculateOrderTotals,
  formatPaisa as sharedFormatPaisa,
  formatPktDateTime as sharedFormatPktDateTime,
  normalizePhone,
  TaxClassConfig
} from '@clothmarket/shared';

export { calculateOrderTotals, normalizePhone };
export type { TaxClassConfig };

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3000/api/v1';

export interface Variant {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  compareAtPaisa?: number;
  stock: number;
  barcode?: string;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  brand?: string;
  categoryId?: string;
  taxClass?: string;
  images: string[];
  variants: Variant[];
}

export interface ShopCategoryItem {
  id: string;
  name: string;
  slug: string;
}

export interface ShopInfo {
  slug: string;
  name: string;
  city: string;
  description: string;
  categories: string[];
  category_items?: ShopCategoryItem[];
  tax_classes?: TaxClassConfig[];
  deliveryNote?: string;
  featured: Product[];
}

export interface ReturnItem {
  order_item_id: string;
  name: string;
  sku: string;
  qty: number;
  unit_price_paisa: number;
  returned_qty: number;
  pending_qty: number;
  request_id: string | null;
  request_status: string | null;
  rejection_note?: string | null;
}

export interface TrackResult {
  number: string;
  status: string;
  timeline: { status: string; at: string }[];
  tracking_no: string | null;
  delivered_at?: string | null;
  return_eligible?: boolean;
  items: ReturnItem[];
}

export function formatPaisa(paisa: number): string {
  return sharedFormatPaisa(paisa);
}

// cs-05: shop timestamps render in PKT, matching the server's business day.
export function formatPktDateTime(iso: string | Date | number): string {
  return sharedFormatPktDateTime(iso);
}

export async function requestReturn(input: {
  order_number: string;
  phone: string;
  order_item_id: string;
  qty: number;
  reason: string;
  slug?: string;
}): Promise<{ ok: boolean; id: string }> {
  const res = await fetch(API_BASE + '/returns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...input,
      phone: normalizePhone(input.phone)
    })
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Return request failed';
    throw new Error(message);
  }
  return res.json() as Promise<{ ok: boolean; id: string }>;
}

// cms-002: token-scoped return request for /track?t= links (no phone collected).
export async function requestReturnByToken(
  token: string,
  input: { order_item_id: string; qty: number; reason: string }
): Promise<{ ok: boolean; id: string }> {
  const res = await fetch(API_BASE + '/returns/by-token/' + encodeURIComponent(token.trim()), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Return request failed';
    throw new Error(message);
  }
  return res.json() as Promise<{ ok: boolean; id: string }>;
}

export async function getShop(slug: string, signal?: AbortSignal): Promise<ShopInfo> {
  const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug), {
    cache: 'no-store',
    signal
  });
  if (res.status === 404) throw new Error('SHOP_NOT_FOUND');
  if (!res.ok) throw new Error('SHOP_LOAD_FAILED');
  return res.json() as Promise<ShopInfo>;
}

export async function getShopProducts(
  slug: string,
  page = 1,
  pageSize = 60,
  search = '',
  category = '',
  signal?: AbortSignal
): Promise<{ data: Product[]; meta?: { total: number; page: number; page_size?: number; pageSize?: number } }> {
  const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (search.trim()) qs.set('q', search.trim());
  if (category.trim()) qs.set('category', category.trim());
  const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/products?' + qs.toString(), {
    cache: 'no-store',
    signal
  });
  if (!res.ok) return { data: [] };
  return res.json() as Promise<{ data: Product[]; meta?: { total: number; page: number; page_size?: number; pageSize?: number } }>;
}

export async function getShopProduct(slug: string, productId: string): Promise<Product | null> {
  const res = await fetch(
    API_BASE + '/s/' + encodeURIComponent(slug) + '/products/' + encodeURIComponent(productId),
    { cache: 'no-store' }
  );
  if (!res.ok) return null;
  return res.json() as Promise<Product>;
}

// FR-STF-006: customer account — OTP session + authenticated profile.
export interface AccountOrder {
  number: string;
  status: string;
  total_paisa: number;
  cod_flag: boolean;
  created_at: string;
  customer_name: string;
  tracking_token: string | null;
  timeline: { status: string; at: string }[];
}

export interface AccountReturn {
  id: string;
  status: string;
  reason: string;
  requested_qty: number;
  resolution: string | null;
  rejection_note?: string | null;
  created_at: string;
  order_number: string;
  item_name: string;
  sku: string;
}

export interface CustomerMe {
  profile: {
    phone: string;
    name: string;
    addresses: string[];
    email?: string | null;
    city?: string | null;
    loyalty_balance?: number;
  };
  orders: AccountOrder[];
  returns: AccountReturn[];
}

export async function requestCustomerOtp(
  slug: string,
  phone: string
): Promise<{ expires_in: number; dev_code?: string }> {
  const res = await fetch(API_BASE + '/storefront/otp/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: slug.trim(), phone: normalizePhone(phone) })
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not send code';
    throw new Error(message);
  }
  return res.json() as Promise<{ expires_in: number; dev_code?: string }>;
}

export async function verifyCustomerOtp(
  slug: string,
  phone: string,
  code: string
): Promise<{ access_token: string }> {
  const res = await fetch(API_BASE + '/storefront/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: slug.trim(), phone: normalizePhone(phone), code: code.trim() })
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Invalid or expired code';
    throw new Error(message);
  }
  return res.json() as Promise<{ access_token: string }>;
}

export class CustomerAuthError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

export async function getCustomerMe(token: string): Promise<CustomerMe> {
  const res = await fetch(API_BASE + '/storefront/me', {
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store'
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    throw new Error('Could not load your account');
  }
  return res.json() as Promise<CustomerMe>;
}

export async function updateCustomerAddresses(
  token: string,
  addresses: string[]
): Promise<CustomerMe> {
  const res = await fetch(API_BASE + '/storefront/me/addresses', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ addresses })
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not save addresses';
    throw new Error(message);
  }
  return res.json() as Promise<CustomerMe>;
}

export async function updateCustomerProfile(
  token: string,
  profile: { email?: string | null; city?: string | null }
): Promise<CustomerMe> {
  const res = await fetch(API_BASE + '/storefront/me/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(profile)
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not save contact details';
    throw new Error(message);
  }
  return res.json() as Promise<CustomerMe>;
}

// E14 (CM-076/CM-077): client helpers for the dispute and content-report
// endpoints. The endpoints themselves already exist (storefront.controller.ts
// POST /storefront/disputes, POST /storefront/reports); these are the first
// storefront UI call sites for them.
export const CUSTOMER_TOKEN_KEY = 'clothmarket_customer_token';

export function getStoredCustomerToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(CUSTOMER_TOKEN_KEY);
  } catch {
    return null;
  }
}

export interface DisputeResult {
  id: string;
  order_number: string;
  status: string;
}

export async function createDispute(input: {
  order_number: string;
  reason: string;
  phone?: string;
  slug?: string;
  token?: string;
}): Promise<DisputeResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (input.token) headers.Authorization = 'Bearer ' + input.token;
  const body: Record<string, string> = {
    order_number: input.order_number.trim(),
    reason: input.reason.trim()
  };
  if (input.phone) body.phone = normalizePhone(input.phone);
  if (input.slug && input.slug.trim()) body.slug = input.slug.trim();
  const res = await fetch(API_BASE + '/storefront/disputes', {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not submit your report';
    throw new Error(message);
  }
  return res.json() as Promise<DisputeResult>;
}

export interface ContentReportResult {
  id: string;
  target_type: string;
  target_id: string;
  status: string;
}

export async function createContentReport(input: {
  target_type: 'shop' | 'product';
  target_id: string;
  reason: string;
  token?: string;
}): Promise<ContentReportResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (input.token) headers.Authorization = 'Bearer ' + input.token;
  const res = await fetch(API_BASE + '/storefront/reports', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      target_type: input.target_type,
      target_id: input.target_id.trim(),
      reason: input.reason.trim()
    })
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not submit your report';
    throw new Error(message);
  }
  return res.json() as Promise<ContentReportResult>;
}
