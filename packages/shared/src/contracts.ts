// Shared API contracts mirroring docs/API-Spec.md and docs/openapi.yaml.
// Money is always integer paisa (fields suffixed _paisa).

export type OrderStatus =
  | 'pending' | 'confirmed' | 'processing' | 'shipped' | 'delivered' | 'cancelled' | 'returned';

export type PaymentMethod = 'cash' | 'card' | 'jazzcash' | 'easypaisa' | 'split';

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded';

export type FulfillmentStatus = 'unfulfilled' | 'packed' | 'shipped' | 'delivered' | 'picked_up' | 'returned';

export type OrderSource = 'pos' | 'storefront' | 'marketplace';

export interface PageMeta {
  page: number;
  page_size: number;
  total: number;
}

export interface Page<T> {
  data: T[];
  meta: PageMeta;
}

export interface TaxBreakdownLine {
  tax_class: string;
  rate_bps: number;
  amount_paisa: number;
}

export interface OrderTimelineEntry {
  status: string;
  at: string; // ISO 8601 UTC
  by: string;
}

export const INVOICE_NUMBER_PREFIX = 'INV';
export const CREDIT_NOTE_PREFIX = 'CN';

// BR-11: legal order status transitions. Single source of truth shared by
// the API and the web dashboard (the Flutter app keeps a commented copy).
export const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
  returned: []
};
