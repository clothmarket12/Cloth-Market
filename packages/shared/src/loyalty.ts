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

// Client mirror of PosService.checkout's F-005 cap (apps/api/src/modules/pos/
// pos.service.ts): never redeem more points than ceil(baseTotal / PAISA_PER_POINT)
// and never discount more than the order total. Deliberately does NOT cap at the
// balance — the server rejects redeem_points > balance with 409
// INSUFFICIENT_POINTS, so UIs cap the input (max attribute) at the balance
// instead of silently under-redeeming. The server recomputes authoritatively.
export function applyLoyaltyRedemption(
  baseTotalPaisa: number,
  requestedPoints: number
): LoyaltyRedemption {
  const safeTotal = Math.max(0, baseTotalPaisa);
  const requested = Math.max(0, Math.floor(requestedPoints));
  const maxNeededPoints = Math.ceil(safeTotal / PAISA_PER_POINT);
  const effectivePoints = Math.min(requested, maxNeededPoints);
  const redeemedPaisa = Math.min(safeTotal, effectivePoints * PAISA_PER_POINT);
  return {
    maxNeededPoints,
    effectivePoints,
    redeemedPaisa,
    payableTotalPaisa: Math.max(0, safeTotal - redeemedPaisa)
  };
}
