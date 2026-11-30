import { describe, expect, it } from 'vitest';
import { legacyProductRedirectUrl } from './legacy-redirect';

const BASE = 'https://shop.example';

function redirect(pathAndQuery: string) {
  const incoming = new URL(pathAndQuery, BASE);
  return legacyProductRedirectUrl(incoming.toString(), incoming.pathname, incoming.searchParams);
}

// AUD-C4-019: legacy /s/<slug>?product=<id> deep links redirect to the
// canonical product page; every non-product query param must survive so
// campaign attribution (utm_*, ref) and filter context are not lost.
describe('legacyProductRedirectUrl (AUD-C4-019)', () => {
  it('redirects to the canonical prefixed product page', () => {
    const url = redirect('/s/my-shop?product=p1');
    expect(url?.toString()).toBe(`${BASE}/en/s/my-shop/p/p1`);
  });

  it('keeps the locale prefix when the legacy link carries one', () => {
    expect(redirect('/ur/s/my-shop?product=p1')?.pathname).toBe('/ur/s/my-shop/p/p1');
    expect(redirect('/en/s/my-shop/?product=p1')?.pathname).toBe('/en/s/my-shop/p/p1');
  });

  it('preserves non-product params and consumes only product', () => {
    const url = redirect('/s/my-shop?product=p1&utm_campaign=summer&ref=ig');
    expect(url?.pathname).toBe('/en/s/my-shop/p/p1');
    expect(url?.searchParams.get('product')).toBeNull();
    expect(url?.searchParams.get('utm_campaign')).toBe('summer');
    expect(url?.searchParams.get('ref')).toBe('ig');
  });

  it('preserves repeated non-product params', () => {
    const url = redirect('/s/my-shop?product=p1&tag=a&tag=b');
    expect(url?.searchParams.getAll('tag')).toEqual(['a', 'b']);
  });

  it('encodes the product id in the path', () => {
    expect(redirect('/s/my-shop?product=a%20b')?.pathname).toBe('/en/s/my-shop/p/a%20b');
  });

  it('returns null when there is no product param', () => {
    expect(redirect('/s/my-shop')).toBeNull();
    expect(redirect('/s/my-shop?product=')).toBeNull();
    expect(redirect('/s/my-shop?utm_campaign=x')).toBeNull();
  });

  it('returns null for non-legacy paths', () => {
    expect(redirect('/s/my-shop/p/p1?product=p1')).toBeNull();
    expect(redirect('/en?product=p1')).toBeNull();
    expect(redirect('/s/my-shop/more?product=p1')).toBeNull();
  });
});
