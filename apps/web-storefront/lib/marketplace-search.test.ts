import { describe, expect, it } from 'vitest';
import { formatPaisa } from '@clothmarket/shared';
import { normalizeMarketplaceResults } from './marketplace-search';

const rawRow = {
  product_id: 'p1',
  product_name: 'Kameez',
  sku: 'SHL-M-WHT',
  price_paisa: '250000',
  shop_slug: 'shop-a',
  shop_name: 'Shop A',
  city: 'Lahore',
  image: null
};

// SYS4-WEB-001: price_paisa arrives as a string (bigint via node-postgres) and
// must not collapse to 'Rs 0.00' through formatPaisa's Number.isFinite guard.
describe('normalizeMarketplaceResults (SYS4-WEB-001)', () => {
  it('coerces a string price_paisa to a Number so formatPaisa renders non-zero', () => {
    const [row] = normalizeMarketplaceResults([rawRow]);
    expect(row.price_paisa).toBe(250000);
    expect(formatPaisa(row.price_paisa)).toBe('Rs 2,500.00');
    expect(formatPaisa(row.price_paisa)).not.toBe('Rs 0.00');
  });

  it('passes an already-numeric price through unchanged', () => {
    const [row] = normalizeMarketplaceResults([{ ...rawRow, price_paisa: 50000 }]);
    expect(row.price_paisa).toBe(50000);
    expect(formatPaisa(row.price_paisa)).toBe('Rs 500.00');
  });

  it('returns an empty list for a non-array payload', () => {
    expect(normalizeMarketplaceResults({})).toEqual([]);
    expect(normalizeMarketplaceResults(null)).toEqual([]);
    expect(normalizeMarketplaceResults('nope')).toEqual([]);
  });

  it('normalizes nullable fields defensively', () => {
    const [row] = normalizeMarketplaceResults([{ product_id: 'p2', price_paisa: '99' }]);
    expect(row.city).toBeNull();
    expect(row.image).toBeNull();
    expect(row.price_paisa).toBe(99);
  });
});
