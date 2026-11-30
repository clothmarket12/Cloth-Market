// Loyalty rates (FR-CRM-005). Single source of truth: the API loyalty
// repository (apps/api/src/modules/loyalty/loyalty.repository.ts) re-exports
// these so POS, storefront and mobile clients mirror the exact server rates.
// 1 point earned per Rs 100 paid; 1 point = Rs 1 = 100 paisa redeemed.
export const EARN_DIVISOR_PAISA = 10000; // Rs 100
export const PAISA_PER_POINT = 100; // Rs 1

export interface LoyaltyRedemption {
  maxNeededPoints: number;
  effectivePoints: number;
  redeemedPaisa: number;
  payableTotalPaisa: number;
}

// Client mirror of the checkout F-005 cap (PosService.checkout /
// StorefrontService.checkout): never redeem more points than
// ceil(baseTotal / paisaPerPoint) and never discount more than the order total.
// SYS-API-001: the rate is per-tenant (tenants.loyalty_config.paisaPerPoint),
// so callers pass it from the shop/loyalty config; PAISA_PER_POINT is only the
// default. Deliberately does NOT cap at the balance — the server rejects
// redeem_points > balance with 409 INSUFFICIENT_POINTS, so UIs cap the input
// (max attribute) at the balance instead of silently under-redeeming. The
// server recomputes authoritatively.
export function applyLoyaltyRedemption(
  baseTotalPaisa: number,
  requestedPoints: number,
  paisaPerPoint: number = PAISA_PER_POINT
): LoyaltyRedemption {
  const safeTotal = Math.max(0, baseTotalPaisa);
  const requested = Math.max(0, Math.floor(requestedPoints));
  const rate =
    Number.isInteger(paisaPerPoint) && paisaPerPoint > 0 ? paisaPerPoint : PAISA_PER_POINT;
  const maxNeededPoints = Math.ceil(safeTotal / rate);
  const effectivePoints = Math.min(requested, maxNeededPoints);
  const redeemedPaisa = Math.min(safeTotal, effectivePoints * rate);
  return {
    maxNeededPoints,
    effectivePoints,
    redeemedPaisa,
    payableTotalPaisa: Math.max(0, safeTotal - redeemedPaisa)
  };
}
