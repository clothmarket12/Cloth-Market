// Repository seam for loyalty (FR-CRM-005). Default rates: 1 point per
// Rs 100 earned; 1 point = Rs 1 redeemed (PAISA_PER_POINT). loy-02: the
// economics are per-tenant now — tenants.loyalty_config holds rates, the
// enabled flag and point expiry; these constants are the defaults and stay
// exported as legacy aliases.
// loy-04: the single source of truth lives in @clothmarket/shared so POS,
// storefront and mobile clients use the exact server rates. Imported locally
// so DEFAULT_LOYALTY_CONFIG below can reference the values.
import { EARN_DIVISOR_PAISA, PAISA_PER_POINT } from '@clothmarket/shared';
export { EARN_DIVISOR_PAISA, PAISA_PER_POINT };

export interface LoyaltyConfig {
  enabled: boolean;            // false: earn is a no-op and redeem is rejected
  earnDivisorPaisa: number;    // paisa spent per point earned
  paisaPerPoint: number;       // paisa value of one point at redemption
  expiryDays: number | null;   // null = points never expire
}

export const DEFAULT_LOYALTY_CONFIG: LoyaltyConfig = {
  enabled: true,
  earnDivisorPaisa: EARN_DIVISOR_PAISA,
  paisaPerPoint: PAISA_PER_POINT,
  expiryDays: null
};

// loy-02: parse/validate a tenant loyalty_config patch. Missing keys fall
// back to DEFAULT_LOYALTY_CONFIG; throws Error(message) on invalid input —
// admin.updateShopSettings maps that to a 400 INVALID_LOYALTY_CONFIG.
export function parseLoyaltyConfig(raw: unknown): LoyaltyConfig {
  if (raw === undefined || raw === null) return { ...DEFAULT_LOYALTY_CONFIG };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('loyalty_config must be an object');
  const r = raw as Record<string, unknown>;
  const out: LoyaltyConfig = { ...DEFAULT_LOYALTY_CONFIG };
  if (r.enabled !== undefined) {
    if (typeof r.enabled !== 'boolean') throw new Error('loyalty_config.enabled must be a boolean');
    out.enabled = r.enabled;
  }
  for (const [key, label] of [['earnDivisorPaisa', 'earnDivisorPaisa'], ['paisaPerPoint', 'paisaPerPoint']] as const) {
    if (r[key] !== undefined) {
      if (typeof r[key] !== 'number' || !Number.isInteger(r[key]) || (r[key] as number) < 1 || (r[key] as number) > 1_000_000) {
        throw new Error('loyalty_config.' + label + ' must be an integer between 1 and 1000000');
      }
      out[key] = r[key] as number;
    }
  }
  if (r.expiryDays !== undefined && r.expiryDays !== null) {
    if (typeof r.expiryDays !== 'number' || !Number.isInteger(r.expiryDays) || r.expiryDays < 1 || r.expiryDays > 3650) {
      throw new Error('loyalty_config.expiryDays must be null or an integer between 1 and 3650');
    }
    out.expiryDays = r.expiryDays;
  }
  return out;
}

export interface LoyaltyEntry {
  id: string;
  tenantId: string;
  phone: string;
  delta: number;
  reason: string;
  refId?: string;
  balanceAfter: number;
  at: string;
  // loy-02: expiry bookkeeping (earn rows only; undefined for legacy rows
  // and for credits such as redeem_reversal, which never expire).
  remaining?: number;
  expiresAt?: string;
}

export abstract class LoyaltyRepository {
  // loy-02: per-tenant economics; '{}'/missing config resolves to defaults.
  abstract getConfig(tenantId: string): Promise<LoyaltyConfig>;
  abstract balance(tenantId: string, phone: string): Promise<number>;
  abstract earn(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  abstract redeem(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  // loy-01: credit redeemed points back on reversal; idempotent per refId.
  abstract redeemReversal(tenantId: string, phone: string, points: number, refId: string): Promise<number>;
  abstract clawback(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number>;
  abstract history(tenantId: string, phone: string): Promise<LoyaltyEntry[]>;
}
