// Shared API contracts mirroring docs/API-Spec.md, docs/openapi.yaml, and PostgreSQL enums.
// Money is always integer paisa (fields suffixed _paisa / Paisa).

export const SHIPMENT_STATUSES = [
  'booked',
  'in_transit',
  'delivered',
  'undelivered',
  'picked_up',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export type FulfillmentStatus = ShipmentStatus;

export const ROLE_NAMES = ['owner', 'manager', 'staff', 'admin', 'customer'] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

export const OUTBOX_STATUSES = ['pending', 'processing', 'done', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface JwtPayloadClaims {
  sub: string;
  role?: RoleName | string;
  tenant_id?: string | null;
  phone?: string;
  scoped?: boolean;
  elev?: boolean;
  typ?: 'access' | 'elevation' | 'support' | string;
  purpose?: string;
  jti?: string;
  is_platform_admin?: boolean;
  customer?: boolean;
  reason?: string;
  iat?: number;
  exp?: number;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  code?: string;
  message?: string;
  field?: string;
  retry_after_seconds?: number;
  threshold_percent?: number;
  [key: string]: unknown;
}

// BR-11: legal order status transitions. Single source of truth shared by
// the API and the web dashboard (the Flutter app keeps a commented copy).
export const ORDER_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'delivered', 'cancelled', 'returned'],
  processing: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
};

// Transitions that can be triggered directly via POST /orders/:id/status
// ('shipped' requires POST /orders/:id/fulfill and 'delivered' requires POST /orders/:id/cod-delivered).
export const DIRECT_ORDER_TRANSITIONS: Record<string, string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['cancelled'],
  shipped: ['cancelled'],
  delivered: [],
  cancelled: [],
  returned: [],
};

export function normalizePhone(raw: string | undefined | null): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed || /[a-zA-Z]/.test(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (/^00923[0-9]{9}$/.test(digits)) {
    return '0' + digits.slice(4);
  }
  if (/^923[0-9]{9}$/.test(digits)) {
    return '0' + digits.slice(2);
  }
  if (/^03[0-9]{9}$/.test(digits)) {
    return digits;
  }
  if (/^3[0-9]{9}$/.test(digits)) {
    return '0' + digits;
  }
  if (trimmed.startsWith('+') && /^[0-9]{10,15}$/.test(digits)) {
    return '+' + digits;
  }
  return trimmed;
}

// ARCH-013: the single raw-input phone gate shared by every API DTO and web
// form. Accepts +92, 0092, 03XX with optional spaces/hyphens; callers
// canonicalize via normalizePhone before persisting or looking up.
export const PHONE_PATTERN = /^\+?[0-9\s-]{10,18}$/;

// ARCH-013: gate applied to normalizePhone() output (storefront client
// checks, audit actor matching): 03XXXXXXXXX or international +10-15 digits.
export const PHONE_NORMALIZED_PATTERN = /^\+?[0-9]{10,15}$/;

export function isValidPkPhone(raw: string | undefined | null): boolean {
  return /^03[0-9]{9}$/.test(normalizePhone(raw));
}
