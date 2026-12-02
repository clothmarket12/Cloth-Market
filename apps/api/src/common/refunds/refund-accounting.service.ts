// ARCH-014: single refund/return accounting domain — refund proration, spend
// reversal, loyalty clawback + full-return redeemed-points credit, credit note
// and refund webhook. Used by ReturnsService.approve (online returns) and
// PosService.returnItems (in-store) so partial/full and prepaid/COD rules
// cannot diverge again. Admin dispute refunds (admin-case.service.ts) and
// order cancel / invoice void (orders.service.ts) keep their own money logic
// (always-full / pre-existing semantics) but mirror this service's webhook +
// payments.status consistency: cancel/void emit 'order.refunded'
// (+ 'order.cancelled'/'invoice.voided'), and a full dispute refund marks the
// payments refunded under reason 'dispute_refund' (AUD-C3-011/012). This
// service itself now also flips payments to 'refunded' on a FULL return
// (AUD-C4-011) so both return channels match those paths.
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CustomerRepository } from '../../modules/customers/customer.repository';
import { WebhooksService } from '../../modules/integrations/webhooks.service';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../../modules/loyalty/loyalty.repository';
import { CreditNoteRecord, OrdersRepository } from '../../modules/orders/orders.repository';

export interface RefundLineProration {
  lineGrossPaisa: number;
  lineDiscountPaisa: number;
  lineTaxPaisa: number;
  lineQty: number;
  returnQty: number;
}

// Shared per-line refund proration (returns and POS used the same shape with
// different sourcing — the arithmetic itself now lives in one place).
export function prorateLineRefundPaisa(l: RefundLineProration): number {
  const qty = Math.max(1, l.lineQty);
  const linePaidTotal = Math.max(0, l.lineGrossPaisa - l.lineDiscountPaisa + l.lineTaxPaisa);
  return Math.round((linePaidTotal * l.returnQty) / qty);
}

// A refund can never exceed what was actually paid (COD/prepaid handled once).
export function clampRefundToPaid(paidPaisa: number, rawRefundPaisa: number): number {
  return Math.min(Math.max(0, paidPaisa), Math.max(0, rawRefundPaisa));
}

export interface RefundAccountingInput {
  tenantId: string;
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  amountPaisa: number; // already clamped to paid by the caller
  /** SYS3-FIN-001: the paid amount BEFORE this refund (the commission basis
   *  snapshot). Callers must capture it before any setPaidPaisa write so a
   *  reordered caller can never over/under-reverse commission. */
  collectedPaisa?: number; // optional: legacy test callers may omit it
  refundMethod: 'cash' | 'original';
  clawbackReason: string; // 'return_refund' | 'pos_return' (history/reporting label)
  isFullReturn: boolean;
  customerPhone?: string;
  loyaltyRedeemedPaisa: number; // order.loyaltyRedeemedPaisa ?? 0
  /**
   * SYS-API-002: exact points spent at checkout (order.loyaltyRedeemedPoints).
   * NULL/undefined on legacy rows → fall back to paisa / current rate.
   */
  loyaltyRedeemedPoints?: number | null;
  /**
   * SYS2-backend-api-006: exact points awarded by the sale
   * (order.loyaltyEarnedPoints). A FULL return claws back this exact count;
   * partial returns keep the paisa/current-rate proportional approximation.
   * NULL/undefined on legacy rows → reconstruction for every return.
   */
  loyaltyEarnedPoints?: number | null;
}

@Injectable()
export class RefundAccountingService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly customers: CustomerRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly webhooks: WebhooksService
  ) {}

  async applyRefund(input: RefundAccountingInput): Promise<CreditNoteRecord> {
    // Credit note first (both channels), then corrections, then the webhook.
    const note = await this.orders.addCreditNote({
      id: randomUUID(),
      tenantId: input.tenantId,
      orderId: input.orderId,
      number: await this.orders.nextNumber(input.tenantId, 'CN'),
      invoiceNumber: input.invoiceNumber,
      amountPaisa: input.amountPaisa,
      refundMethod: input.refundMethod,
      createdAt: new Date().toISOString()
    });

    // AUD-C4-011: a FULL return zeroes paid_paisa and issues a full credit
    // note, so payments.status must flip to 'refunded' exactly like the
    // cancel/void/dispute paths (AUD-C2-010 / AUD-C3-012). markPaymentsRefunded
    // joins the ambient UnitOfWork and is idempotent; on a full return
    // paid_paisa is already zero so its paid_paisa reset is harmless.
    if (input.isFullReturn && input.amountPaisa > 0) {
      await this.orders.markPaymentsRefunded?.(input.tenantId, input.orderId, input.clawbackReason);
    }

    // SYS3-FIN-001 / BR-16: refunds reduce commission. Reverse the order's
    // commission proportionally to the refunded share of the collected amount
    // (recorded in commission_reversals), so the monthly statement locks the
    // post-refund figure instead of a 100% commission on a returned order.
    await this.orders.reverseCommission?.(input.tenantId, input.orderId, input.amountPaisa, input.collectedPaisa);

    if (input.customerPhone && input.amountPaisa > 0) {
      // P4-H03: reverse spend; decrement order count only on a full return.
      await this.customers.reverseOnRefund(input.tenantId, input.customerPhone, input.amountPaisa, input.isFullReturn);
      // loy-02: corrections run even while the program is disabled. The
      // fallback is belt-and-braces only — both repository implementations
      // always return a config (in-memory returns DEFAULT when unset;
      // typeorm's parseLoyaltyConfig falls back to DEFAULT on null).
      const cfg = (await this.loyalty.getConfig(input.tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
      // SYS2-backend-api-006: a FULL return claws back the exact points the
      // sale awarded (persisted at award time); a partial return has no
      // per-line earn record, so it keeps the proportional paisa/current-rate
      // approximation.
      const persistedEarned =
        typeof input.loyaltyEarnedPoints === 'number' && Number.isFinite(input.loyaltyEarnedPoints)
          ? Math.max(0, Math.floor(input.loyaltyEarnedPoints))
          : null;
      const points =
        input.isFullReturn && persistedEarned !== null
          ? persistedEarned
          : Math.floor(input.amountPaisa / cfg.earnDivisorPaisa);
      if (points > 0) {
        await this.loyalty.clawback(input.tenantId, input.customerPhone, points, input.clawbackReason, input.orderId);
      }
      // loy-01 / ARCH-014: credit redeemed points back only when the FULL
      // order is returned — kept items still carry the redemption discount.
      // (Previously POS credited on partial returns and skipped full returns
      // whose refund earned zero points.)
      if (input.isFullReturn && (input.loyaltyRedeemedPaisa > 0 || (input.loyaltyRedeemedPoints ?? 0) > 0)) {
        // SYS-API-002: credit back the exact count debited at sale time; the
        // paisa/rate reconstruction is only a legacy-row fallback.
        const points =
          typeof input.loyaltyRedeemedPoints === 'number' && Number.isFinite(input.loyaltyRedeemedPoints)
            ? Math.max(0, Math.floor(input.loyaltyRedeemedPoints))
            : Math.floor(input.loyaltyRedeemedPaisa / cfg.paisaPerPoint);
        if (points > 0) {
          await this.loyalty.redeemReversal(
            input.tenantId,
            input.customerPhone,
            points,
            input.orderId
          );
        }
      }
    }

    // Refund webhook for BOTH channels (online returns previously missed it).
    if (input.amountPaisa > 0) {
      await this.webhooks.dispatch(input.tenantId, 'order.refunded', {
        order: input.orderNumber,
        amount_paisa: input.amountPaisa
      });
    }
    return note;
  }
}
