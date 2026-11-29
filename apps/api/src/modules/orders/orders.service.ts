import { HttpException, Injectable, Optional } from '@nestjs/common';
import { UnitOfWork } from '../../database/unit-of-work';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { InvoiceRecord, OrderRecord, OrdersRepository } from './orders.repository';

// Order orchestration that must be atomic across modules.
@Injectable()
export class OrdersService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly catalog: CatalogRepository,
    private readonly uow: UnitOfWork,
    @Optional() private readonly customers?: CustomerRepository,
    @Optional() private readonly loyalty?: LoyaltyRepository
  ) {}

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
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        // F-017: Only reverse paid amount (unpaid COD orders have paidPaisa=0 and do not add to totalSpentPaisa).
        const unrefundedPaisa = Math.max(0, order.paidPaisa);
        await this.customers?.reverseOnRefund(tenantId, phone, unrefundedPaisa, true);
        if (unrefundedPaisa > 0) {
          const loyaltyCfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
          const points = Math.floor(unrefundedPaisa / loyaltyCfg.earnDivisorPaisa);
          if (points > 0) {
            await this.loyalty?.clawback(tenantId, phone, points, 'order_cancelled', order.id);
          }
        }
        // loy-04 review fix: COD orders paid 0 paisa at checkout but their
        // redeemed points were spent — reverse them on cancel regardless of
        // paidPaisa so redemption is never stranded on unpaid orders.
        const redeemedPaisa = order.loyaltyRedeemedPaisa ?? 0;
        if (redeemedPaisa > 0) {
          const loyaltyCfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
          await this.loyalty?.redeemReversal(tenantId, phone, Math.floor(redeemedPaisa / loyaltyCfg.paisaPerPoint), order.id);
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
        const order = await this.orders.findOrder(tenantId, invoice.orderId);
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
          await this.orders.setPaidPaisa(tenantId, order.id, 0);
          await this.orders.markPaymentsRefunded?.(tenantId, order.id, reason);
          const phone = order.customerSnapshot?.phone;
          if (phone) {
            await this.customers?.reverseOnRefund(tenantId, phone, priorPaidPaisa, true);
            const loyaltyCfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
            const points = Math.floor(priorPaidPaisa / loyaltyCfg.earnDivisorPaisa);
            if (points > 0) {
              await this.loyalty?.clawback(tenantId, phone, points, 'invoice_voided', order.id);
            }
            // loy-04 review fix: redeemed points reverse on void regardless of
            // the paid amount (COD orders carry redeemed points too).
            const redeemedPaisa = order.loyaltyRedeemedPaisa ?? 0;
            if (redeemedPaisa > 0) {
              await this.loyalty?.redeemReversal(tenantId, phone, Math.floor(redeemedPaisa / loyaltyCfg.paisaPerPoint), order.id);
            }
          }
          const targetStatus = order.status === 'delivered' ? 'returned' : 'cancelled';
          await this.orders.transition(tenantId, order.id, targetStatus, by, {
            reason: 'invoice voided: ' + reason
          });
        }
      }
      if (idempotency) {
        await this.orders.completeCheckout(tenantId, idempotency.key, invoice.number, invoice, idempotency.requestHash);
      }
      return invoice;
    });
  }
}
