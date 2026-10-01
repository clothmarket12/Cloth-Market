export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3000/api/v1';

export interface Variant {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  stock: number;
  barcode?: string;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  brand?: string;
  images: string[];
  variants: Variant[];
}

export interface ShopInfo {
  slug: string;
  name: string;
  city: string;
  description: string;
  categories: string[];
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
}

export interface TrackResult {
  number: string;
  status: string;
  timeline: { status: string; at: string }[];
  tracking_no: string | null;
  items: ReturnItem[];
}

export function formatPaisa(paisa: number): string {
  return 'Rs ' + (paisa / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 });
}

export async function requestReturn(input: {
  order_number: string;
  phone: string;
  order_item_id: string;
  qty: number;
  reason: string;
}): Promise<{ ok: boolean; id: string }> {
  const res = await fetch(API_BASE + '/returns', {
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

export async function getShop(slug: string): Promise<ShopInfo> {
  const res = await fetch(API_BASE + '/s/' + slug, { cache: 'no-store' });
  if (!res.ok) throw new Error('Shop not found');
  return res.json() as Promise<ShopInfo>;
}

// FR-STF-006: customer account — OTP session + authenticated profile.
export interface AccountOrder {
  number: string;
  status: string;
  total_paisa: number;
  cod_flag: boolean;
  created_at: string;
  customer_name: string;
  timeline: { status: string; at: string }[];
}

export interface AccountReturn {
  id: string;
  status: string;
  reason: string;
  requested_qty: number;
  resolution: string | null;
  created_at: string;
  order_number: string;
  item_name: string;
  sku: string;
}

export interface CustomerMe {
  profile: { phone: string; name: string; addresses: string[] };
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
    body: JSON.stringify({ slug, phone })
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
    body: JSON.stringify({ slug, phone, code })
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

export async function getCustomerMe(token: string): Promise<CustomerMe> {
  const res = await fetch(API_BASE + '/storefront/me', {
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store'
  });
  if (!res.ok) {
    if (res.status === 401) throw new Error('Session expired — please sign in again');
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
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Could not save addresses';
    throw new Error(message);
  }
  return res.json() as Promise<CustomerMe>;
}
