import { describe, expect, it } from 'vitest';
import {
  attemptForFailure,
  checkoutRecoveryHref,
  classifyCheckoutFailure,
  idempotencyKeyAfterFailure,
  idempotencyKeyForEdit,
  isAmbiguousFailure
} from './checkout-recovery';

const makeKey = () => 'new-key';

// SYS2-SF-001: a lost response must never lead to a silent second order.
describe('classifyCheckoutFailure (SYS2-SF-001)', () => {
  it('matches the idempotency codes before the status buckets', () => {
    expect(classifyCheckoutFailure(409, 'IDEMPOTENCY_KEY_REUSED')).toBe('key_reused');
    expect(classifyCheckoutFailure(409, 'CHECKOUT_IN_PROGRESS')).toBe('in_progress');
  });

  it('classifies a thrown fetch (status 0) as network', () => {
    expect(classifyCheckoutFailure(0)).toBe('network');
    expect(classifyCheckoutFailure(-1)).toBe('network');
  });

  it('classifies 5xx as an ambiguous server failure', () => {
    expect(classifyCheckoutFailure(500)).toBe('server');
    expect(classifyCheckoutFailure(502)).toBe('server');
  });

  it('classifies 429 separately (rate limited: keep key, no order may exist)', () => {
    expect(classifyCheckoutFailure(429)).toBe('rate_limited');
  });

  it('treats other 4xx responses as conclusive rejections', () => {
    expect(classifyCheckoutFailure(400)).toBe('rejected');
    expect(classifyCheckoutFailure(404)).toBe('rejected');
    expect(classifyCheckoutFailure(409, 'STOCK_INSUFFICIENT')).toBe('rejected');
  });
});

describe('isAmbiguousFailure (SYS2-SF-001)', () => {
  it('is true for every outcome that may have created an order', () => {
    for (const kind of ['network', 'in_progress', 'server', 'key_reused'] as const) {
      expect(isAmbiguousFailure(kind)).toBe(true);
    }
  });

  it('is false for a provable rejection or a 429 (no order was created)', () => {
    expect(isAmbiguousFailure('rejected')).toBe(false);
    expect(isAmbiguousFailure('rate_limited')).toBe(false);
  });
});

describe('attemptForFailure (SYS2-SF-001)', () => {
  it('records the key and phone for ambiguous failures', () => {
    expect(attemptForFailure('k1', '+923001234567', 'network')).toEqual({
      key: 'k1',
      phone: '+923001234567',
      kind: 'maybe_placed'
    });
    expect(attemptForFailure('k1', '+923001234567', 'server')?.kind).toBe('maybe_placed');
    expect(attemptForFailure('k1', '+923001234567', 'in_progress')?.kind).toBe('maybe_placed');
  });

  it('distinguishes a reused key, which proves an earlier attempt existed', () => {
    expect(attemptForFailure('k1', '+923001234567', 'key_reused')?.kind).toBe('key_reused');
  });

  it('returns null for a conclusive rejection or a 429 (no order was created)', () => {
    expect(attemptForFailure('k1', '+923001234567', 'rejected')).toBeNull();
    expect(attemptForFailure('k1', '+923001234567', 'rate_limited')).toBeNull();
  });
});

describe('idempotencyKeyAfterFailure (SYS2-SF-001)', () => {
  it('keeps the key whenever the outcome is unknown so a retry replays', () => {
    for (const kind of ['network', 'in_progress', 'server', 'key_reused', 'rate_limited'] as const) {
      expect(idempotencyKeyAfterFailure(kind, 'current-key', makeKey)).toBe('current-key');
    }
  });

  it('mints a fresh key only for a conclusively rejected request', () => {
    expect(idempotencyKeyAfterFailure('rejected', 'current-key', makeKey)).toBe('new-key');
  });
});

describe('idempotencyKeyForEdit (SYS2-SF-001)', () => {
  it('never mints a new key while an attempt is unresolved', () => {
    const unresolved = { key: 'k1', phone: '+923001234567', kind: 'maybe_placed' as const };
    expect(idempotencyKeyForEdit(unresolved, 'current-key', makeKey)).toBe('current-key');
  });

  it('mints a new key when there is no unresolved attempt', () => {
    expect(idempotencyKeyForEdit(null, 'current-key', makeKey)).toBe('new-key');
  });
});

describe('checkoutRecoveryHref (SYS2-SF-001)', () => {
  it('links to tracking with tenant context only (no phone in the URL)', () => {
    expect(checkoutRecoveryHref('lahore-threads')).toBe('/track?slug=lahore-threads');
    expect(checkoutRecoveryHref('lahore-threads')).not.toContain('phone');
  });

  it('falls back to the bare tracking page without a slug', () => {
    expect(checkoutRecoveryHref('  ')).toBe('/track');
  });
});
