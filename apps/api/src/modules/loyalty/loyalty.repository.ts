// Repository seam for loyalty (FR-CRM-005). Dev rates: 1 point per Rs 100
// earned; 1 point = Rs 1 redeemed (PAISA_PER_POINT).
export const EARN_DIVISOR_PAISA = 10000; // Rs 100
export const PAISA_PER_POINT = 100; // Rs 1

export interface LoyaltyEntry {
  id: string;
  tenantId: string;
  phone: string;
  delta: number;
  reason: string;
  refId?: string;
  balanceAfter: number;
  at: string;
}

export abstract class LoyaltyRepository {
  abstract balance(tenantId: string, phone: string): Promise<number>;
  abstract earn(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  abstract redeem(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  // loy-01: credit redeemed points back on reversal; idempotent per refId.
  abstract redeemReversal(tenantId: string, phone: string, points: number, refId: string): Promise<number>;
  abstract clawback(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  abstract history(tenantId: string, phone: string): Promise<LoyaltyEntry[]>;
}
