import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import Notice, { LiveStatus } from '../app/components/Notice';

// SYS-UX-001 / SYS-UX-011: storefront async feedback must be exposed to AT and
// identity inputs must carry autocomplete tokens. There is no DOM test runner
// in this app, so this mirrors the globals-css source-contract style: the
// shared Notice is exercised directly, and the page wiring is asserted from
// source (the exact attributes a rendered DOM would expose).

const appRoot = fileURLToPath(new URL('../app/', import.meta.url));

function source(relative: string): string {
  return readFileSync(path.join(appRoot, relative), 'utf8');
}

const checkout = source('[locale]/s/[slug]/checkout/CheckoutClient.tsx');
const track = source('[locale]/track/TrackForm.tsx');
const account = source('[locale]/account/AccountForm.tsx');
const shop = source('[locale]/s/[slug]/ShopBrowser.tsx');
const product = source('[locale]/s/[slug]/p/[productId]/ProductDetails.tsx');
const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');

describe('shared Notice live-region semantics (SYS-UX-001)', () => {
  it('role=alert is assertive and role=status (default) is polite', () => {
    const alert = Notice({ role: 'alert', children: 'Could not place order' });
    expect((alert.props as { role?: string }).role).toBe('alert');
    expect((alert.props as Record<string, unknown>)['aria-live']).toBe('assertive');
    expect((alert.props as Record<string, unknown>)['aria-atomic']).toBe('true');

    const status = Notice({ children: 'Code sent' });
    expect((status.props as { role?: string }).role).toBe('status');
    expect((status.props as Record<string, unknown>)['aria-live']).toBe('polite');
  });

  it('renders the kind as a notice class and forwards ids for aria-describedby', () => {
    const el = Notice({ kind: 'err', id: 'checkout-error', children: 'bad' });
    expect((el.props as { className?: string }).className).toBe('notice err');
    expect((el.props as { id?: string }).id).toBe('checkout-error');
  });

  it('LiveStatus renders an off-screen polite live region (SYS2-SF-004)', () => {
    const el = LiveStatus({ children: 'Cart (2)' });
    expect((el.props as { className?: string }).className).toBe('sr-only');
    expect((el.props as Record<string, unknown>)['aria-live']).toBe('polite');
    expect((el.props as Record<string, unknown>)['aria-atomic']).toBe('true');
  });
});

describe('storefront a11y wiring (SYS-UX-001)', () => {
  it('checkout surfaces quote/cart errors as live notices with a retry (SYS-UX-002)', () => {
    expect(checkout).toContain('import Notice');
    expect(checkout).toContain('id="checkout-error"');
    // Quote error is an alert with a Retry that re-runs the quote effect.
    expect(checkout).toMatch(/quoteError &&[\s\S]*?role="alert"/);
    expect(checkout).toMatch(/setQuoteReload\(\(n\) => n \+ 1\)/);
    expect(checkout).toContain('aria-invalid={phone.trim().length > 0 && !isPhoneValid}');
    expect(checkout).toContain('aria-describedby={error ? \'checkout-error\' : undefined}');
  });

  it('tracking wires errors, token-mode retry and autocomplete (SYS-UX-001/003/011)', () => {
    expect(track).toContain('import Notice');
    expect(track).toContain('id="track-error"');
    expect(track).toContain('aria-describedby={error ? \'track-error\' : undefined}');
    expect(track).toContain('autoComplete="tel"');
    // Token mode hides the number+phone form and calls trackByToken on retry.
    expect(track).toMatch(/tokenMode \?[\s\S]*?trackByToken\(\)/);
  });

  it('account OTP/error notices and identity autocomplete tokens (SYS-UX-001/011)', () => {
    expect(account).toContain('import Notice');
    expect(account).toContain('id="account-error"');
    expect(account).toMatch(/role="status"[\s\S]*?account\.codeSent/);
    expect(account).toContain('autoComplete="tel"');
    expect(account).toContain('autoComplete="one-time-code"');
    expect(account).toContain('autoComplete="email"');
  });

  it('cart-count changes are announced via the shared live region (SYS-UX-001 / SYS2-SF-004)', () => {
    for (const file of [shop, product]) {
      // SYS2-SF-004: the exported LiveStatus is adopted instead of a second,
      // divergent inline aria-live span.
      expect(file).toContain('import Notice, { LiveStatus }');
      expect(file).toMatch(/<LiveStatus>\{t\('nav\.cart'/);
      expect(file).not.toMatch(/<span aria-live="polite" aria-atomic="true">/);
    }
  });

  it('ships a visually-hidden utility for live regions', () => {
    expect(css).toMatch(/\.sr-only\s*\{[\s\S]*?clip:\s*rect\(0, 0, 0, 0\)/);
  });
});

describe('document outline (SYS-UX-010)', () => {
  it('checkout has an h1 and no stray h3 section titles', () => {
    expect(checkout).toMatch(/<h1[^>]*>\{t\('checkout\.title'\)\}/);
    expect(checkout).not.toMatch(/<h3/);
  });

  it('catalog and marketplace results are grouped under an h2', () => {
    expect(shop).toContain("t('shop.products')");
    expect(shop).toMatch(/<h2[^>]*products-heading/);
  });
});

describe('manual marketplace submit keeps the URL price cap (SYS-SF-005 / SYS2-SF-002)', () => {
  const search = readFileSync(
    new URL('../app/components/MarketplaceSearch.tsx', import.meta.url),
    'utf8'
  );

  it('passes the URL-derived maxPricePaisa through instead of null', () => {
    expect(search).toMatch(/onSubmit[\s\S]*?applySearch\(q, city, maxPricePaisa\)/);
    expect(search).toMatch(/search\(queryText\.trim\(\), cityText\.trim\(\), priceCap\)/);
    expect(search).not.toMatch(/setMaxPricePaisa\(null\);\s*void search\(q, city, null\)/);
  });

  it('mirrors the executed query back into the URL (router.replace)', () => {
    expect(search).toContain('marketplaceQueryString');
    expect(search).toMatch(/router\.replace\(nextHref, \{ scroll: false \}\)/);
    // An active cap is visible and removable (no invisible filter).
    expect(search).toMatch(/maxPricePaisa !== null[\s\S]*?t\('search\.priceCap'/);
    expect(search).toMatch(/onClick=\{clearPriceCap\}/);
  });
});
