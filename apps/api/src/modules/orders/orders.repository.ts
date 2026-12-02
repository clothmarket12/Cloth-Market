// Repository seam for the order book: TypeORM implementation backed by
// migration 001_initial_schema.sql; in-memory fallback when DATABASE_URL is
// not configured.
export interface OrderLineRecord {
  variantId: string;
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  status: 'reserved' | 'deducted' | 'restored' | 'refunded';
  // BR-05: how much of this line has already been returned (refund bounding).
  returnedQty: number;
}

export interface PaymentLineRecord {
  method: 'cash' | 'card' | 'jazzcash' | 'easypaisa';
  amountPaisa: number;
  gatewayRef?: string;
  invoiceId?: string;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  number: string;
  source: 'pos' | 'storefront' | 'marketplace';
  status: 'pending' | 'confirmed' | 'processing' | 'shipped' | 'delivered' | 'cancelled' | 'returned';
  customerSnapshot: { name?: string; phone?: string; address?: string };
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  shippingPaisa: number;
  totalPaisa: number;
  paidPaisa: number;
  codFlag: boolean;
  payments: PaymentLineRecord[];
  items: OrderLineRecord[];
  timeline: { status: string; at: string; by: string }[];
  trackingNo?: string;
  /** Unguessable public tracking token (storefront orders). */
  trackingToken?: string | null;
  commissionPaisa?: number;
  /** loy-01: paisa value of loyalty points redeemed at checkout. */
  loyaltyRedeemedPaisa?: number;
  /**
   * SYS-API-002: exact points spent at checkout. NULL/undefined on legacy
   * rows: reversal paths fall back to loyaltyRedeemedPaisa / current rate.
   */
  loyaltyRedeemedPoints?: number | null;
  /**
   * SYS2-backend-api-006: exact points awarded by the sale. NULL/undefined on
   * legacy rows: reversal paths reconstruct from paisa at the current rate.
   */
  loyaltyEarnedPoints?: number | null;
  createdBy?: string;
  createdAt: string;
}

export interface InvoiceRecord {
  id: string;
  tenantId: string;
  orderId?: string;
  type: 'sale' | 'credit' | 'subscription';
  number: string;
  totalPaisa: number;
  taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[];
  // SYS4-XSYS-001: invoice composition so the printed document reconciles to
  // the grand total. Nullable for legacy rows (pre-migration 087).
  subtotalPaisa?: number;
  discountPaisa?: number;
  shippingPaisa?: number;
  voided: boolean;
  voidReason?: string;
  createdAt: string;
}

// PERF-003: slim order projection for the sales/statements JSON report paths —
// only the scalar fields those consumers read, so the query never hydrates
// items/payments (which multiplied rows order x item x payment).
export interface OrderSummaryRow {
  id: string;
  number: string;
  source: OrderRecord['source'];
  status: OrderRecord['status'];
  totalPaisa: number;
  paidPaisa: number;
  commissionPaisa: number;
  codFlag: boolean;
  /** First recorded payment method (statement 'payment_method'), if any. */
  paymentMethod?: string;
  createdAt: string;
}

export interface CreditNoteRecord {
  id: string;
  tenantId: string;
  orderId?: string;
  number: string;
  invoiceNumber: string;
  amountPaisa: number;
  refundMethod: 'cash' | 'original';
  createdAt: string;
}

import type { InvoicePdfData } from './invoice-pdf';

// BR-11: legal status transitions. Single source of truth lives in the
// shared package so the web dashboard imports the same table.
export { ORDER_TRANSITIONS as TRANSITIONS } from '@clothmarket/shared';

export abstract class OrdersRepository {
  abstract nextNumber(tenantId: string, prefix: string): Promise<string>;
  abstract addOrder(order: OrderRecord): Promise<OrderRecord>;
  abstract setLoyaltyRedeemedPaisa(tenantId: string, orderId: string, paisa: number): Promise<void>;
  /** SYS-API-002: persist the exact point count debited at checkout. */
  abstract setLoyaltyRedeemedPoints(tenantId: string, orderId: string, points: number): Promise<void>;
  /** SYS2-backend-api-006: persist the exact point count awarded at sale. */
  abstract setLoyaltyEarnedPoints(tenantId: string, orderId: string, points: number): Promise<void>;
  abstract addInvoice(invoice: InvoiceRecord): Promise<InvoiceRecord>;
  abstract addCreditNote(note: CreditNoteRecord): Promise<CreditNoteRecord>;
  abstract listOrders(
    tenantId: string,
    filters: {
      status?: string;
      q?: string;
      /** dash-10: inclusive day filters, YYYY-MM-DD, UTC-anchored boundaries (validated by the controller). */
      from?: string;
      to?: string;
      page?: number;
      pageSize?: number;
    }
  ): Promise<{ data: OrderRecord[]; total: number }>;
  abstract findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined>;
  abstract findOrderForUpdate(tenantId: string, orderId: string): Promise<OrderRecord | undefined>;
  abstract findInvoice(tenantId: string, invoiceId: string): Promise<InvoiceRecord | undefined>;
  abstract findInvoiceByOrder(tenantId: string, orderId: string): Promise<InvoiceRecord | undefined>;
  // FR-INV-003: everything the print-ready A4 invoice needs (invoice + shop +
  // customer + line items) resolved in one tenant-scoped read. Resolves the
  // trimmed value by invoice number first, then by uuid id.
  abstract findInvoicePdfData(tenantId: string, idOrNumber: string): Promise<InvoicePdfData | undefined>;
  abstract transition(
    tenantId: string,
    orderId: string,
    to: string,
    by: string,
    extra: { trackingNo?: string; reason?: string }
  ): Promise<OrderRecord>;
  abstract voidInvoice(tenantId: string, invoiceId: string, reason: string): Promise<InvoiceRecord>;
  // BR-05: register a return against the order lines, incrementing the
  // returned quantity per line (never exceeding the sold quantity).
  abstract restoreOrderItems(
    tenantId: string,
    orderId: string,
    items: { variantId: string; qty: number }[]
  ): Promise<void>;
  // BR-05: mark all order lines restored (order cancellation path).
  abstract markItemsRestored(tenantId: string, orderId: string): Promise<void>;
  // Link the order's payments to its invoice after invoice creation.
  abstract attachInvoiceToPayments(tenantId: string, orderId: string, invoiceId: string): Promise<void>;
  // NFR-013 / F-051: persistent checkout idempotency shared by POS and storefront.
  // tryClaimCheckout returns true when this request owns the key; otherwise
  // the caller must replay the stored response via getCheckoutReplay.
  abstract tryClaimCheckout(tenantId: string, key: string, requestHash?: string): Promise<boolean>;
  abstract getCheckoutReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined>;
  abstract completeCheckout(
    tenantId: string,
    key: string,
    orderNumber: string,
    response: unknown,
    requestHash?: string
  ): Promise<void>;
  abstract report(tenantId: string, from: Date, to: Date): Promise<{ orders: OrderRecord[]; creditNotes: CreditNoteRecord[] }>;
  // PERF-003: scalar-only projection for the sales/statements JSON reports.
  abstract reportSummary(
    tenantId: string,
    from: Date,
    to: Date
  ): Promise<{ orders: OrderSummaryRow[]; creditNotes: CreditNoteRecord[] }>;
  // PERF-003: SQL-side aggregation seams — KPI/trend/Z/COD paths must not
  // materialize the full order window. Row-level paths keep using report().
  abstract salesAggregates(tenantId: string, from: Date, to: Date): Promise<{
    salesPaisa: number;
    orders: number;
    paymentMix: { method: string; amountPaisa: number }[];
    refundsPaisa: number;
    refundsByMethod: { method: string; amountPaisa: number }[];
  }>;
  abstract salesTrend(tenantId: string, from: Date, to: Date): Promise<
    { date: string; salesPaisa: number; orders: number; refundsPaisa: number }[]
  >;
  abstract countSalesOrders(tenantId: string, from: Date, to: Date): Promise<number>;
  abstract posAggregates(
    tenantId: string,
    from: Date,
    to: Date,
    staffId?: string
  ): Promise<{
    salesPaisa: number;
    orders: number;
    paymentMix: { method: string; amountPaisa: number }[];
    refundsCount: number;
    refundsPaisa: number;
    refundsByMethod: { method: string; amountPaisa: number }[];
  }>;
  abstract codRows(tenantId: string, from: Date, to: Date): Promise<{
    rows: { number: string; source: string; createdAt: string; totalPaisa: number; paidPaisa: number; collectedPaisa: number }[];
    totals: { orders: number; totalPaisa: number; collectedPaisa: number; refundsPaisa: number; outstandingPaisa: number };
  }>;
  // PERF-003/PERF-020: keyset-paged row streams for the CSV exporters
  // (bounded memory + backpressure via Readable.from). CamelCase row shapes;
  // the service maps them onto the snake_case CSV row types.
  abstract streamSalesRows(
    tenantId: string,
    from: Date,
    to: Date
  ): AsyncIterable<{ number: string; source: string; status: string; totalPaisa: number; paidPaisa: number; createdAt: string }>;
  abstract streamStatementSourceRows(
    tenantId: string,
    from: Date,
    to: Date
  ): AsyncIterable<{
    number: string;
    source: string;
    createdAt: string;
    method: string;
    codFlag: boolean;
    grossPaisa: number;
    refundsPaisa: number;
    commissionPaisa: number;
  }>;
  abstract setCommission(tenantId: string, orderId: string, commissionPaisa: number): Promise<OrderRecord | undefined>;
  // M-20: record the COD amount actually collected on delivery.
  abstract setPaidPaisa(tenantId: string, orderId: string, paidPaisa: number): Promise<OrderRecord | undefined>;
  abstract findOrderPublic(
    number: string,
    phone: string,
    slug?: string
  ): Promise<(OrderRecord & { deliveredAt?: string | null }) | undefined>;

  async getCheckoutStatus?(
    tenantId: string,
    key: string
  ): Promise<{ status: 'completed' | 'in_progress' | 'not_found'; response?: unknown }>;
  async releaseCheckout?(tenantId: string, key: string): Promise<void>;
  async markPaymentsRefunded?(tenantId: string, orderId: string, reason?: string): Promise<void>;
  async recordPayment?(tenantId: string, orderId: string, payment: PaymentLineRecord): Promise<void>;
  /**
   * SYS3-FIN-001: prorated commission reversal on refund (BR-16). Returns the
   * paisa amount actually reversed (0 when the order carries no commission or
   * the refund is 0). Optional so callers can guard with `?.`.
   */
  async reverseCommission?(tenantId: string, orderId: string, refundPaisa: number, collectedPaisa?: number): Promise<number>;
}
