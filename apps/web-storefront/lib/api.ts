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

// AUD-C1-019: client-side fetches must resolve within the same 5s budget the
// server-side catalog helpers use (lib/server-catalog.ts), so a socket that
// accepts but never responds cannot leave the UI in a permanent busy state.
// The deadline is composed with any caller signal (unmount / supersede) so
// neither abort source cancels the other.
export const CLIENT_FETCH_TIMEOUT_MS = 5000;

export function timeoutSignal(signal?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(CLIENT_FETCH_TIMEOUT_MS);
  // AUD-C3-017: AbortSignal.any is Baseline-2024 (Safari 17.4+, Chrome 116+,
  // Firefox 124+). On older engines it is undefined and calling it throws
  // before fetch is issued, breaking shop browsing + marketplace search.
  // There is no polyfill, so feature-detect and fall back to the timeout
  // signal alone (caller supersede-abort is lost on those engines only).
  if (!signal || typeof AbortSignal.any !== 'function') return timeout;
  return AbortSignal.any([signal, timeout]);
}

// AbortSignal.timeout rejects with a DOMException named 'TimeoutError'. A
// caller-side abort ('AbortError') is a supersede, not a timeout, and is
// handled by the caller that owns the controller.
export function isTimeoutError(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'TimeoutError'
  );
}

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
  /** SYS-API-001: tenant loyalty economics (server-authoritative rate). */
  loyalty?: {
    enabled: boolean;
    earnDivisorPaisa: number;
    paisaPerPoint: number;
  };
}

export interface ReturnItem {
  orderItemId: string;
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
  returnedQty: number;
  pendingQty: number;
  requestId: string | null;
  requestStatus: string | null;
  rejectionNote?: string | null;
}

export interface TrackResult {
  number: string;
  status: string;
  timeline: { status: string; at: string }[];
  trackingNo: string | null;
  deliveredAt?: string | null;
  returnEligible?: boolean;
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
    }),
    signal: timeoutSignal()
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
    body: JSON.stringify(input),
    signal: timeoutSignal()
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
  // PERF-008: the API answers catalog reads with Cache-Control: public,
  // max-age=60 + ETag; drop no-store so the browser can reuse/revalidate.
  const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug), {
    signal: timeoutSignal(signal)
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
  // PERF-008: cacheable public catalog (Cache-Control + ETag from the API).
  const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/products?' + qs.toString(), {
    signal: timeoutSignal(signal)
  });
  // AUD-C1-020: a failed catalog read must be distinguishable from a genuinely
  // empty catalog. Callers render an error + retry state instead of the
  // "no products" empty state.
  if (!res.ok) throw new Error('CATALOG_LOAD_FAILED');
  return res.json() as Promise<{ data: Product[]; meta?: { total: number; page: number; page_size?: number; pageSize?: number } }>;
}

// AUD-C2-019: mirror getShop's contract — a deleted/hidden product (404) is
// distinguishable from an outage/timeout so ProductDetails can render a
// no-retry not-found state instead of a perpetual, ambiguous "load failed".
export async function getShopProduct(slug: string, productId: string): Promise<Product> {
  // PERF-008: cacheable public catalog (Cache-Control + ETag from the API).
  let res: Response;
  try {
    res = await fetch(
      API_BASE + '/s/' + encodeURIComponent(slug) + '/products/' + encodeURIComponent(productId),
      { signal: timeoutSignal() }
    );
  } catch (err) {
    // A timeout is a transient failure (retryable), not a missing product.
    if (isTimeoutError(err)) throw new Error('PRODUCT_LOAD_FAILED');
    throw err;
  }
  if (res.status === 404) throw new Error('PRODUCT_NOT_FOUND');
  if (!res.ok) throw new Error('PRODUCT_LOAD_FAILED');
  return res.json() as Promise<Product>;
}

// cms-012 (4.24): server-authoritative cart quote — same pricing path as
// POST /s/:slug/checkout. Thrown errors carry { status, code, quote }.
export interface CartQuoteLine {
  variantId: string; name: string; sku: string; qty: number;
  unitPricePaisa: number; taxClass: string; stock: number;
}
export interface CartQuote {
  lines: CartQuoteLine[];
  subtotalPaisa: number; taxPaisa: number; shippingPaisa: number; totalPaisa: number;
  taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[];
}
export async function getCartQuote(
  slug: string,
  items: { variantId: string; qty: number }[],
  zoneId?: string,
  // SYS-PERF-009: callers may supersede an in-flight quote (qty stepping).
  signal?: AbortSignal
): Promise<CartQuote> {
  const res = await fetch(API_BASE + '/s/' + encodeURIComponent(slug) + '/cart/quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, zone_id: zoneId || undefined }),
    signal: timeoutSignal(signal)
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error(typeof json?.message === 'string' ? json.message : 'Quote failed'),
      { status: res.status, code: json?.code, quote: json?.quote }
    );
  }
  return res.json() as Promise<CartQuote>;
}

// FR-STF-006: customer account — OTP session + authenticated profile.
export interface AccountOrder {
  number: string;
  status: string;
  totalPaisa: number;
  codFlag: boolean;
  createdAt: string;
  customerName: string | null;
  trackingToken: string | null;
  timeline: { status: string; at: string }[];
}

export interface AccountReturn {
  id: string;
  status: string;
  reason: string;
  requestedQty: number;
  resolution: string | null;
  rejectionNote?: string | null;
  createdAt: string;
  orderNumber: string;
  itemName: string;
  sku: string;
}

export interface CustomerMe {
  profile: {
    phone: string;
    name: string;
    addresses: string[];
    email?: string | null;
    city?: string | null;
    loyaltyBalance?: number;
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
    body: JSON.stringify({ slug: slug.trim(), phone: normalizePhone(phone) }),
    signal: timeoutSignal()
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
    body: JSON.stringify({ slug: slug.trim(), phone: normalizePhone(phone), code: code.trim() }),
    signal: timeoutSignal()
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

// cms-0xx: account sign-in — the BFF verifies the OTP and sets the httpOnly
// session cookie; no token is returned to (or held by) the browser.
export async function verifyAccountSession(
  slug: string,
  phone: string,
  code: string
): Promise<void> {
  const res = await fetch('/account/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: slug.trim(), phone: normalizePhone(phone), code: code.trim() }),
    signal: timeoutSignal()
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    const message =
      typeof json === 'object' && json !== null && 'message' in json
        ? String((json as { message: unknown }).message)
        : 'Invalid or expired code';
    throw new Error(message);
  }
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
    cache: 'no-store',
    signal: timeoutSignal()
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    throw new Error('Could not load your account');
  }
  return res.json() as Promise<CustomerMe>;
}

// cms-0xx: cookie-backed (BFF) customer-session helpers. The httpOnly
// SameSite cookie holds the JWT; the browser never stores it in localStorage.

export async function getAccountMe(): Promise<CustomerMe> {
  const res = await fetch('/account/me', { cache: 'no-store', signal: timeoutSignal() });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new CustomerAuthError('Session expired — please sign in again', res.status);
    }
    throw new Error('Could not load your account');
  }
  return res.json() as Promise<CustomerMe>;
}

export async function updateAccountAddresses(addresses: string[]): Promise<CustomerMe> {
  const res = await fetch('/account/me/addresses', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses }),
    signal: timeoutSignal()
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

export async function updateAccountProfile(
  profile: { email?: string | null; city?: string | null }
): Promise<CustomerMe> {
  const res = await fetch('/account/me/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
    signal: timeoutSignal()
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
}): Promise<DisputeResult> {
  // cms-0xx: the BFF forwards the cookie session as Authorization Bearer when
  // present, else falls back to the guest `phone` identity.
  const body: Record<string, string> = {
    order_number: input.order_number.trim(),
    reason: input.reason.trim()
  };
  if (input.phone) body.phone = normalizePhone(input.phone);
  if (input.slug && input.slug.trim()) body.slug = input.slug.trim();
  const res = await fetch('/account/disputes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: timeoutSignal()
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
  /** Retry path for a stale/expired session: the BFF forwards anonymously. */
  anonymous?: boolean;
}): Promise<ContentReportResult> {
  // AUD-C1-017: go through the BFF, which forwards the httpOnly cookie token.
  // No localStorage read — the legacy customer-token flow is gone.
  const res = await fetch('/account/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_type: input.target_type,
      target_id: input.target_id.trim(),
      reason: input.reason.trim(),
      ...(input.anonymous ? { anonymous: true } : {})
    }),
    signal: timeoutSignal()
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
