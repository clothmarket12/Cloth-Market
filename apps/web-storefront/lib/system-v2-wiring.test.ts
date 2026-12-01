import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { en } from './i18n/en';
import { ur } from './i18n/ur';

// System-audit v2 source contracts. Like lib/a11y.test.ts, this app has no DOM
// test runner, so the page wiring is asserted from source.

const appRoot = fileURLToPath(new URL('../app/', import.meta.url));
function source(relative: string): string {
  return readFileSync(path.join(appRoot, relative), 'utf8');
}

const checkout = source('[locale]/s/[slug]/checkout/CheckoutClient.tsx');
const account = source('[locale]/account/AccountForm.tsx');

// SYS2-SF-001: a lost checkout response must be recoverable without creating
// a second order.
describe('checkout lost-response recovery wiring (SYS2-SF-001)', () => {
  it('classifies failures and keeps the key while the outcome is unknown', () => {
    expect(checkout).toContain("from '@/lib/checkout-recovery'");
    expect(checkout).toContain('classifyCheckoutFailure(res.status, code)');
    expect(checkout).toMatch(/isAmbiguousFailure\(kind\)[\s\S]*?attemptForFailure\(idemKey, normalizedPhone, kind\)/);
    // The old silent-regeneration branch is gone.
    expect(checkout).not.toMatch(/const preserveKey =[\s\S]*?setIdemKey\(crypto\.randomUUID\(\)\)/);
  });

  it('never mints a new key on a payload edit while an attempt is unresolved', () => {
    // changeQty, resetLoyalty and the redemption input all go through the helper.
    const edits = checkout.match(/idempotencyKeyForEdit\(ambiguous, key, \(\) => crypto\.randomUUID\(\)\)/g);
    expect(edits?.length).toBeGreaterThanOrEqual(3);
    expect(checkout).not.toMatch(/setIdemKey\(crypto\.randomUUID\(\)\);\s*\/\/ payload/);
    expect(checkout).toContain("idempotencyKeyAfterFailure(kind, key, () => crypto.randomUUID())");
  });

  it('warns the customer and offers status-check / explicit new-order actions', () => {
    expect(checkout).toContain("setAmbiguous(attemptForFailure(idemKey, normalizedPhone, 'network'))");
    expect(checkout).toContain('checkoutRecoveryHref(slug)');
    expect(checkout).toContain("t('checkout.checkStatus')");
    expect(checkout).toContain("t('checkout.startNewOrder')");
    expect(checkout).toMatch(/ambiguous &&[\s\S]*?role="alert"/);
  });
});

// SYS2-SF-003: the OTP flow must authenticate against a real tenant.
describe('account tenant selection wiring (SYS2-SF-003)', () => {
  it('no longer ships demo-shop as the default slug', () => {
    expect(account).not.toContain('demo-shop');
    expect(account).toContain("const [slug, setSlug] = useState('')");
  });

  it('validates/auto-selects against the live shop list', () => {
    expect(account).toContain("from '@/lib/account-tenant'");
    expect(account).toMatch(/setSlug\(\(current\) => resolveTenantSlug\(current, list\)\)/);
    expect(account).toContain('!isTenantSlug(slug)');
  });

  it('keeps the dev tenant out of the fallback placeholder', () => {
    expect(en['account.slugPh']).not.toContain('demo-shop');
    expect(ur['account.slugPh']).not.toContain('demo-shop');
  });
});

// SYS2-SF-004: remove the dead dictionary keys left by SYS-UX-001.
describe('dead i18n keys (SYS2-SF-004)', () => {
  it('drops the orphaned zoneDays/zonesRetry strings in both locales', () => {
    for (const dictionary of [en, ur]) {
      expect(Object.prototype.hasOwnProperty.call(dictionary, 'checkout.zoneDays')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(dictionary, 'checkout.zonesRetry')).toBe(false);
    }
  });
});
