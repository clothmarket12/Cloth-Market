// qa-08 (6.10): pure money logic extracted from pos.service.ts so the
// change-making and discount-threshold rules are directly unit-testable
// (and mutation-testable) without a repository-backed checkout.

/** Cash payment line (cs-11: narrowed to cash until a client implements non-cash checkout). */
export interface PaymentLine {
  method: 'cash';
  amountPaisa: number;
}

// SEC-006: a malformed PIN_DISCOUNT_THRESHOLD_PERCENT must fail closed to the
// default (20), never NaN — `Math.max(0, NaN)` is NaN and would silently
// disable the discount guard (any NaN comparison is false, so `value > NaN`
// is always false and an oversized discount would skip the elevation check).
export function parseDiscountThresholdPercent(raw: string | undefined): number {
  const n = Number(raw ?? 20);
  return Number.isFinite(n) ? Math.max(0, n) : 20;
}

/**
 * FR-POS-002 / BR-10: whether a discount exceeds the configured threshold
 * (and therefore requires a PIN-verified elevation token). Percent discounts
 * compare directly; amount discounts compare against the threshold share of
 * the gross subtotal (0-subtotal carts can never exceed).
 */
export function selectApplicableDiscount(
  discount: { type: 'percent' | 'amount'; value: number },
  thresholdPercent: number,
  subtotalPaisa: number
): boolean {
  if (discount.type === 'percent') {
    return discount.value > thresholdPercent;
  }
  return subtotalPaisa > 0 && discount.value > Math.round((subtotalPaisa * thresholdPercent) / 100);
}

/**
 * F-29 / F-005: allocate the change due across the cash tenders (in list
 * order) and drop any 0-paisa remainder so the net recorded payments sum
 * exactly to the order total — 100%-discounted or loyalty-covered checkouts
 * keep every payment row above the DB per-row CHECK
 * payments_amount_paisa_check (amount_paisa > 0). SYS-DB-005: that named
 * constraint (verified live, 001_initial_schema.sql) enforces only the per-row
 * amount > 0; the "sum equals order total" invariant is application-enforced
 * by the checkout service's tendered >= total check plus this allocator.
 */
export function allocateChange(payments: PaymentLine[], changeDuePaisa: number): PaymentLine[] {
  let remaining = changeDuePaisa;
  return payments
    .map((p) => {
      if (p.method === 'cash' && remaining > 0) {
        const deduct = Math.min(p.amountPaisa, remaining);
        remaining -= deduct;
        return { ...p, amountPaisa: p.amountPaisa - deduct };
      }
      return p;
    })
    .filter((p) => p.amountPaisa > 0);
}
