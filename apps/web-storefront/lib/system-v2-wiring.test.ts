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
const shop = source('[locale]/s/[slug]/ShopBrowser.tsx');

// SYS2-SF-001: a lost checkout response must be recoverable without creating
// a second order.
describe('checkout lost-response recovery wiring (SYS2-SF-001)', () => {
  it('classifies failures and keeps the key while the outcome is unknown', () => {
    expect(checkout).toContain("from '@/lib/checkout-recovery'");
    expect(checkout).toContain('classifyCheckoutFailure(res.status, code)');
    expect(checkout).toMatch(/isAmbiguousFailure\(kind\)[\s\S]*?attemptForFailure\(idemKey, normalizedPhone, kind\)/);
    // The old silent-regeneration branch is gone.
    expect(checkout).not.toMatch(/const preserveKey =[\s\S]*?setIdemKey\(randomId\(\)\)/);
  });

  it('never mints a new key on a payload edit while an attempt is unresolved', () => {
    // changeQty, resetLoyalty and the redemption input all go through the helper.
    const edits = checkout.match(/idempotencyKeyForEdit\(ambiguous, key, \(\) => randomId\(\)\)/g);
    expect(edits?.length).toBeGreaterThanOrEqual(3);
    expect(checkout).not.toMatch(/setIdemKey\(randomId\(\)\);\s*\/\/ payload/);
    expect(checkout).toContain("idempotencyKeyAfterFailure(kind, key, () => randomId())");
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

// v3 findings fixed in components that have no DOM test runner (see the note
// in lib/a11y.test.ts): the page wiring is asserted from source.
describe('v3 web wiring (SYS3)', () => {
  it('checkout mints idempotency keys through the secure-context-safe generator (SYS3-WEB-003)', () => {
    expect(checkout).toContain("import { randomId } from '@/lib/id';");
    expect(checkout).not.toMatch(/crypto\.randomUUID/);
    expect(checkout).toMatch(/useState\(\(\) => randomId\(\)\)/);
  });

  it('checkout no longer refetches zones when the selected zone changes (SYS3-WEB-005)', () => {
    expect(checkout).toContain('setZoneId((cur) => cur || zoneList[0].id)');
    expect(checkout).toContain('}, [slug, t]);');
    expect(checkout).not.toContain('}, [slug, zoneId, t]);');
  });

  it('shop browser restores the seeded catalog on return to no-filter (SYS3-WEB-001)', () => {
    expect(shop).toMatch(
      /skipInitialProducts && page === 1 && !debouncedQuery && !categoryId[\s\S]*?setCatalog\(initialProducts \?\? \[\]\)/
    );
    expect(shop).toContain('setTotal(initialTotal)');
    expect(shop).toContain('setLoadingProducts(false)');
  });

  it('account save failures render as alerts, not success banners (SYS3-WEB-002)', () => {
    expect(account).toContain("type SaveNotice = { kind: 'ok' | 'err'; text: string } | null;");
    expect(account).toContain("role={addressMsg.kind === 'ok' ? 'status' : 'alert'}");
    expect(account).toContain("role={contactMsg.kind === 'ok' ? 'status' : 'alert'}");
  });
});
