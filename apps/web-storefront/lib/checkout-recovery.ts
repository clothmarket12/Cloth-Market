// SYS2-SF-001: recovering from a checkout whose outcome the browser never saw.
//
// The server dedupes checkouts by (Idempotency-Key + request hash): a
// bit-identical retry replays the original order, but a changed payload with
// the same key is rejected as IDEMPOTENCY_KEY_REUSED. The client used to mint
// a fresh key on every qty/phone edit and on IDEMPOTENCY_KEY_REUSED, so any
// edit between a lost response and the retry silently created a SECOND order.
//
// Rule enforced below: while an attempt's outcome is unknown, the key is
// never regenerated. The retry either replays the order or surfaces
// IDEMPOTENCY_KEY_REUSED, which the UI turns into an explicit warning the
// customer must acknowledge before a new order can be placed.

export type CheckoutFailureKind =
  | 'network'
  | 'in_progress'
  | 'server'
  | 'key_reused'
  | 'rate_limited'
  | 'rejected';

/** An attempt whose order may already exist server-side. */
export interface CheckoutAttempt {
  /** Idempotency-Key the attempt was submitted with. */
  key: string;
  /** Normalized phone the attempt was submitted with (shown as context). */
  phone: string;
  kind: 'maybe_placed' | 'key_reused';
}

/**
 * Classify a failed checkout submit. `status <= 0` means fetch itself threw
 * (network failure/timeout), so no response status exists.
 * IDEMPOTENCY_KEY_REUSED / CHECKOUT_IN_PROGRESS arrive as 409 and must be
 * matched by code before the status buckets.
 */
export function classifyCheckoutFailure(
  status: number,
  code?: string | null
): CheckoutFailureKind {
  if (code === 'IDEMPOTENCY_KEY_REUSED') return 'key_reused';
  if (code === 'CHECKOUT_IN_PROGRESS') return 'in_progress';
  if (status <= 0) return 'network';
  if (status >= 500) return 'server';
  if (status === 429) return 'rate_limited';
  return 'rejected';
}

/**
 * True when the failure does not prove the server rejected the request, so an
 * order may have been created (and the response lost). A 429 is rate limiting,
 * not an unknown outcome — it keeps the key but does not raise the warning.
 */
export function isAmbiguousFailure(kind: CheckoutFailureKind): boolean {
  return kind === 'network' || kind === 'in_progress' || kind === 'server' || kind === 'key_reused';
}

/** The warning state to keep until the customer resolves the attempt. */
export function attemptForFailure(
  key: string,
  phone: string,
  kind: CheckoutFailureKind
): CheckoutAttempt | null {
  if (!isAmbiguousFailure(kind)) return null;
  return { key, phone, kind: kind === 'key_reused' ? 'key_reused' : 'maybe_placed' };
}

/**
 * Key to retry with. Ambiguous failures keep the current key so an identical
 * retry replays the original order (429 too, matching the previous behavior);
 * a provably rejected request created no order, so a fresh key is safe there.
 */
export function idempotencyKeyAfterFailure(
  kind: CheckoutFailureKind,
  currentKey: string,
  makeKey: () => string
): string {
  return isAmbiguousFailure(kind) || kind === 'rate_limited' ? currentKey : makeKey();
}

/**
 * Key to use after a payload edit. Minting a new key while an attempt is
 * unresolved is exactly what opened the duplicate-order window, so the key is
 * preserved; the next submit then either replays (unchanged) or hits
 * IDEMPOTENCY_KEY_REUSED (changed), which the UI surfaces instead of silently
 * creating another order.
 */
export function idempotencyKeyForEdit(
  unresolved: CheckoutAttempt | null,
  currentKey: string,
  makeKey: () => string
): string {
  return unresolved ? currentKey : makeKey();
}

/**
 * The public tracking page, prefilled only with tenant context. Per cms-018
 * the customer phone must never travel in a URL (history/referrers/logs); the
 * customer enters their order number and phone on the page instead.
 */
export function checkoutRecoveryHref(slug: string): string {
  const clean = slug.trim();
  return clean ? '/track?slug=' + encodeURIComponent(clean) : '/track';
}
