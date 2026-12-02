import { HttpException, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { UnitOfWork } from '../../database/unit-of-work';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../loyalty/loyalty.repository';
import {
  InvoiceRecord,
  OrderLineRecord,
  OrderRecord,
  OrdersRepository,
  PaymentLineRecord
} from './orders.repository';

// ARCH-011 (6.4): the document side of a checkout — everything the domain
// writes to the order book when a POS or storefront sale completes. Kept as a
// plain input record (no business logic inside fulfillCheckout) so the two
// aggregate services stay responsible for their own pricing/loyalty rules.
export interface FulfillCheckoutInput {
  id: string;
  source: 'pos' | 'storefront';
  status: 'confirmed' | 'pending';
  trackingToken?: string;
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
  createdAt: string;
  createdBy?: string;
  /** loy-01: paisa value of loyalty points redeemed at checkout (0 = none). */
  loyaltyRedeemedPaisa?: number;
  /**
   * SYS-API-002: exact point count spent at checkout. Persisted so reversal
   * paths credit back exactly what was debited even if the tenant changes
   * paisaPerPoint between the sale and the reversal.
   */
  loyaltyRedeemedPoints?: number;
  taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[];
}

// Order orchestration that must be atomic across modules.
@Injectable()
export class OrdersService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly catalog: CatalogRepository,
    private readonly uow: UnitOfWork,
    @Optional() private readonly customers?: CustomerRepository,
    @Optional() private readonly loyalty?: LoyaltyRepository,
    // AUD-C3-011: webhook feed parity with RefundAccountingService. Optional so
    // unit/desktop constructions without the integrations module still work
    // (dispatch is a no-op without an outbox/DB).
    @Optional() private readonly webhooks?: WebhooksService
  ) {}

  // ARCH-011 (6.4): the checkout document-write facade consumed by
  // PosService/StorefrontService. Creates the order (sequence number
  // allocated at document insert, DB-020), links the loyalty redemption and
  // the sale invoice, and attaches the net payments — all through the ambient
  // UnitOfWork transaction the caller wraps (stock locks always precede the
  // sequence lock, so callers must reserve stock first).
  async fulfillCheckout(
    tenantId: string,
    input: FulfillCheckoutInput
  ): Promise<{ order: OrderRecord; invoice: InvoiceRecord }> {
    const order = await this.orders.addOrder({
      id: input.id,
      tenantId,
      // DB-020: allocate at document insert. next_tenant_seq's (tenant_id,
      // kind) row lock is held to commit, so allocating before the stock
      // checks would serialize same-shop checkouts and lock the sequence row
      // before the variant rows (storefront locks stock first — deadlock
      // hazard). Stock locks always precede the sequence lock.
      number: await this.orders.nextNumber(tenantId, 'ORD'),
      source: input.source,
      status: input.status,
      trackingToken: input.trackingToken,
      customerSnapshot: input.customerSnapshot,
      subtotalPaisa: input.subtotalPaisa,
      discountPaisa: input.discountPaisa,
      taxPaisa: input.taxPaisa,
      shippingPaisa: input.shippingPaisa,
      totalPaisa: input.totalPaisa,
      paidPaisa: input.paidPaisa,
      codFlag: input.codFlag,
      payments: input.payments,
      items: input.items,
      timeline: input.timeline,
      createdBy: input.createdBy,
      createdAt: input.createdAt
    });
    // loy-01: durable linkage so reversal paths credit the points back
    // idempotently (reuses migration 040's column — no new migration).
    if (input.loyaltyRedeemedPaisa && input.loyaltyRedeemedPaisa > 0) {
      await this.orders.setLoyaltyRedeemedPaisa(tenantId, order.id, input.loyaltyRedeemedPaisa);
    }
    if (input.loyaltyRedeemedPoints && input.loyaltyRedeemedPoints > 0) {
      await this.orders.setLoyaltyRedeemedPoints(tenantId, order.id, input.loyaltyRedeemedPoints);
      order.loyaltyRedeemedPoints = input.loyaltyRedeemedPoints;
    }
    const invoice = await this.orders.addInvoice({
      id: randomUUID(),
      tenantId,
      orderId: order.id,
      type: 'sale',
      number: await this.orders.nextNumber(tenantId, 'INV'),
      totalPaisa: input.totalPaisa,
      taxBreakdown: input.taxBreakdown,
      subtotalPaisa: input.subtotalPaisa,
      discountPaisa: input.discountPaisa,
      shippingPaisa: input.shippingPaisa,
      voided: false,
      createdAt: input.createdAt
    });
    if (input.payments.length > 0) {
      await this.orders.attachInvoiceToPayments(tenantId, order.id, invoice.id);
    }
    return { order, invoice };
  }

  // ARCH-011 (6.4): checkout idempotency pass-throughs. Aggregate services
  // (PosService, StorefrontService) claim/complete/release keys through the
  // domain facade instead of mutating the repository directly.
  async tryClaimCheckout(tenantId: string, key: string, requestHash?: string): Promise<boolean> {
    return this.orders.tryClaimCheckout(tenantId, key, requestHash);
  }

  async completeCheckout(
    tenantId: string,
    key: string,
    orderNumber: string,
    response: unknown,
    requestHash?: string
  ): Promise<void> {
    await this.orders.completeCheckout(tenantId, key, orderNumber, response, requestHash);
  }

  async releaseCheckout(tenantId: string, key: string): Promise<void> {
    await this.orders.releaseCheckout?.(tenantId, key);
  }

  /**
   * SYS-API-002: points to credit back on a reversal. Prefer the exact count
   * persisted at checkout; legacy rows (column NULL) fall back to the old
   * paisa/current-rate reconstruction.
   */
  private async redemptionPoints(
    tenantId: string,
    order: { loyaltyRedeemedPaisa?: number; loyaltyRedeemedPoints?: number | null }
  ): Promise<number> {
    if (typeof order.loyaltyRedeemedPoints === 'number' && Number.isFinite(order.loyaltyRedeemedPoints)) {
      return Math.max(0, Math.floor(order.loyaltyRedeemedPoints));
    }
    const paisa = Math.max(0, order.loyaltyRedeemedPaisa ?? 0);
    if (paisa <= 0) return 0;
    const cfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
    return Math.floor(paisa / cfg.paisaPerPoint);
  }

  /**
   * SYS2-backend-api-006: points to claw back on a reversal. Prefer the exact
   * count persisted at sale (migration 080); legacy rows (column NULL) fall
   * back to the old paisa/current-rate reconstruction.
   */
  private async earnedPointsToClawBack(
    tenantId: string,
    order: { loyaltyEarnedPoints?: number | null },
    reversalPaisa: number
  ): Promise<number> {
    if (typeof order.loyaltyEarnedPoints === 'number' && Number.isFinite(order.loyaltyEarnedPoints)) {
      return Math.max(0, Math.floor(order.loyaltyEarnedPoints));
    }
    const cfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
    return Math.floor(Math.max(0, reversalPaisa) / cfg.earnDivisorPaisa);
  }

  // BR-05/BR-11 / F-25 / P4-H03: cancelling an order restores only the unreturned portion
  // of deducted/reserved stock, marks the lines restored, and reverses customer spend/loyalty.
  async cancel(
    tenantId: string,
    orderId: string,
    reason: string | undefined,
    by: string
  ): Promise<{ order: OrderRecord; restoredItems: number }> {
    return this.uow.run(async () => {
      const order = await this.orders.transition(tenantId, orderId, 'cancelled', by, { reason });
      let restoredItems = 0;
      const restored: { variantId: string; qty: number }[] = [];
      for (const item of order.items) {
        if (item.status === 'deducted' || item.status === 'reserved') {
          const unreturnedQty = Math.max(0, item.qty - (item.returnedQty ?? 0));
          if (unreturnedQty > 0) {
            restored.push({ variantId: item.variantId, qty: unreturnedQty });
            restoredItems += unreturnedQty;
          }
        }
      }
      if (restored.length > 0) {
        // PERF-004: one batch restore + movement write for the whole order
        // instead of a per-line round trip (duplicate variantIds from legacy
        // lines are merged by the repository's guard).
        await this.catalog.adjustStocks(
          tenantId,
          restored.map((r) => ({
            variantId: r.variantId,
            delta: r.qty,
            reason: 'return',
            note: 'order cancelled ' + order.number,
            refType: 'order',
            refId: orderId
          })),
          by
        );
      }
      await this.orders.markItemsRestored(tenantId, orderId);
      // AUD-C2-010: cancelling a PAID order must mirror voidInvoice's money
      // block, otherwise paid_paisa stays at the collected amount, the
      // payments stay captured, and every later refund path rejects the
      // cancelled order — leaving the money records permanently stranded.
      // Run inside the same uow as the stock restore above.
      const paidToRefund = Math.max(0, order.paidPaisa);
      if (paidToRefund > 0) {
        // SYS4-FIN-002: a cancel that refunds collected money is the same
        // commission-reversing event as void/returns — mirror voidInvoice so a
        // paid cancel never keeps delivery-time commission on a refunded sale.
        await this.orders.reverseCommission?.(tenantId, orderId, paidToRefund, paidToRefund);
        await this.orders.setPaidPaisa(tenantId, orderId, 0);
        await this.orders.markPaymentsRefunded?.(tenantId, orderId, 'order_cancelled');
        const saleInvoice = await this.orders.findInvoiceByOrder(tenantId, orderId);
        await this.orders.addCreditNote({
          id: randomUUID(),
          tenantId,
          orderId,
          number: await this.orders.nextNumber(tenantId, 'CN'),
          invoiceNumber: saleInvoice?.number ?? order.number,
          amountPaisa: paidToRefund,
          refundMethod: 'original',
          createdAt: new Date().toISOString()
        });
        // AUD-C3-011: cancel issued a real refund (credit note + payments
        // refunded) but — unlike the returns paths routed through
        // RefundAccountingService — never told webhook consumers. Enqueue the
        // same 'order.refunded' event here (joins the ambient uow via the
        // outbox) so accounting/ERP integrations see cancel refunds too.
        await this.webhooks?.dispatch(tenantId, 'order.refunded', {
          order: order.number,
          amount_paisa: paidToRefund
        });
      }
      // AUD-C3-011: also surface the state change itself (previously no
      // cancellation event existed anywhere in the API).
      await this.webhooks?.dispatch(tenantId, 'order.cancelled', {
        order: order.number
      });
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        // F-017: Only reverse paid amount (unpaid COD orders have paidPaisa=0
        // and do not add to totalSpentPaisa). Use paidToRefund (captured
        // BEFORE setPaidPaisa(0) above — the in-memory transition returns the
        // live stored object, so order.paidPaisa is already zeroed here).
        const unrefundedPaisa = paidToRefund;
        await this.customers?.reverseOnRefund(tenantId, phone, unrefundedPaisa, true);
        if (unrefundedPaisa > 0) {
          // SYS2-backend-api-006: exact sale-time earn when persisted; legacy
          // rows use the current tenant divisor.
          const points = await this.earnedPointsToClawBack(tenantId, order, unrefundedPaisa);
          if (points > 0) {
            await this.loyalty?.clawback(tenantId, phone, points, 'order_cancelled', order.id);
          }
        }
        // loy-04 review fix: COD orders paid 0 paisa at checkout but their
        // redeemed points were spent — reverse them on cancel regardless of
        // paidPaisa so redemption is never stranded on unpaid orders.
        const redeemedPaisa = order.loyaltyRedeemedPaisa ?? 0;
        const redeemedPoints = await this.redemptionPoints(tenantId, order);
        if (redeemedPaisa > 0 || redeemedPoints > 0) {
          await this.loyalty?.redeemReversal(tenantId, phone, redeemedPoints, order.id);
        }
      }
      return { order, restoredItems };
    });
  }

  // F-09 / P4-H03 / F-004: Voiding a sale invoice reverses stock, cancels/returns the underlying order,
  // marks payments refunded, and claws back customer spend and loyalty points atomically.
  async voidInvoice(
    tenantId: string,
    invoiceId: string,
    reason: string,
    by: string,
    idempotency?: { key: string; requestHash: string }
  ): Promise<InvoiceRecord> {
    return this.uow.run(async () => {
      // APIDB-003: claim inside the transaction — a failed void rolls the
      // claim back so the key stays retry-able, and a concurrent duplicate
      // blocks on the PK insert and replays the stored result after commit.
      if (idempotency) {
        const owned = await this.orders.tryClaimCheckout(tenantId, idempotency.key, idempotency.requestHash);
        if (!owned) {
          const replay = await this.orders.getCheckoutReplay(tenantId, idempotency.key, idempotency.requestHash);
          if (replay) return replay as InvoiceRecord;
          throw new HttpException(
            { code: 'VOID_IN_PROGRESS', message: 'A void with this idempotency key is already in progress' },
            409
          );
        }
      }
      const invoice = await this.orders.voidInvoice(tenantId, invoiceId, reason);
      if (invoice.orderId) {
        // AUD-C1-013: take the order row lock BEFORE reading returnedQty/paid
        // state. A concurrent partial-return approval (which locks the order
        // row for its whole transaction) must serialize with the void, exactly
        // like cancel/returnItems do; otherwise the void restores stock and
        // reverses spend from a stale snapshot and inflates inventory.
        const order = await this.orders.findOrderForUpdate(tenantId, invoice.orderId);
        if (order && order.status !== 'cancelled' && order.status !== 'returned') {
          const priorPaidPaisa = Math.max(0, order.paidPaisa);
          const restored: { variantId: string; qty: number }[] = [];
          for (const item of order.items) {
            if (item.status === 'deducted' || item.status === 'reserved') {
              const unreturnedQty = Math.max(0, item.qty - (item.returnedQty ?? 0));
              if (unreturnedQty > 0) {
                restored.push({ variantId: item.variantId, qty: unreturnedQty });
              }
            }
          }
          if (restored.length > 0) {
            // PERF-004: one batch restore + movement write for the whole
            // order instead of a per-line round trip.
            await this.catalog.adjustStocks(
              tenantId,
              restored.map((r) => ({
                variantId: r.variantId,
                delta: r.qty,
                reason: 'return',
                note: 'invoice voided ' + invoice.number,
                refType: 'invoice',
                refId: invoiceId
              })),
              by
            );
          }
          await this.orders.markItemsRestored(tenantId, order.id);
          // SYS4-FIN-002: voiding a delivered online order's invoice refunds the
          // customer in full, so the delivery-time commission must reverse too
          // (BR-16 parity with returns/POS). Reverses the FULL commission using
          // the pre-zeroed snapshot; a no-op when the order never earned
          // commission (POS or not-yet-delivered).
          await this.orders.reverseCommission?.(tenantId, order.id, priorPaidPaisa, priorPaidPaisa);
          await this.orders.setPaidPaisa(tenantId, order.id, 0);
          await this.orders.markPaymentsRefunded?.(tenantId, order.id, reason);
          // AUD-C3-011: a void that refunds collected money is the same money
          // event as a return refund — emit it on the webhook feed.
          if (priorPaidPaisa > 0) {
            await this.webhooks?.dispatch(tenantId, 'order.refunded', {
              order: order.number,
              amount_paisa: priorPaidPaisa
            });
          }
          const phone = order.customerSnapshot?.phone;
          if (phone) {
            await this.customers?.reverseOnRefund(tenantId, phone, priorPaidPaisa, true);
            // SYS2-backend-api-006: exact sale-time earn when persisted.
            const points = await this.earnedPointsToClawBack(tenantId, order, priorPaidPaisa);
            if (points > 0) {
              await this.loyalty?.clawback(tenantId, phone, points, 'invoice_voided', order.id);
            }
            // loy-04 review fix: redeemed points reverse on void regardless of
            // the paid amount (COD orders carry redeemed points too).
            const redeemedPaisa = order.loyaltyRedeemedPaisa ?? 0;
            const redeemedPoints = await this.redemptionPoints(tenantId, order);
            if (redeemedPaisa > 0 || redeemedPoints > 0) {
              await this.loyalty?.redeemReversal(tenantId, phone, redeemedPoints, order.id);
            }
          }
          const targetStatus = order.status === 'delivered' ? 'returned' : 'cancelled';
          await this.orders.transition(tenantId, order.id, targetStatus, by, {
            reason: 'invoice voided: ' + reason
          });
        }
      }
      // AUD-C3-011: surface the invoice state change itself (previously no
      // invoice.voided event existed anywhere in the API).
      await this.webhooks?.dispatch(tenantId, 'invoice.voided', {
        invoice: invoice.number,
        reason
      });
      if (idempotency) {
        await this.orders.completeCheckout(tenantId, idempotency.key, invoice.number, invoice, idempotency.requestHash);
      }
      return invoice;
    });
  }
}
