import { describe, expect, it } from 'vitest';
import { marketplaceQueryString, parseMarketplaceParams } from './marketplace-params';

const parse = (qs: string) => parseMarketplaceParams(new URLSearchParams(qs));

// AUD-C4-018: the URL is authoritative for the marketplace form. Params
// present -> search them; params absent -> the effect resets the form.
describe('parseMarketplaceParams (AUD-C4-018)', () => {
  it('reads q/city/max_price when present', () => {
    expect(parse('q=Lawn&city=Lahore&max_price=50000')).toEqual({
      q: 'Lawn',
      city: 'Lahore',
      maxPricePaisa: 50000,
      present: true
    });
  });

  it('reports present when only one param is set', () => {
    expect(parse('q=Lawn').present).toBe(true);
    expect(parse('city=Karachi').present).toBe(true);
    expect(parse('max_price=100').present).toBe(true);
  });

  it('treats a parameter-less URL as absent with empty values', () => {
    expect(parse('')).toEqual({ q: '', city: '', maxPricePaisa: null, present: false });
    expect(parse('utm_campaign=summer').present).toBe(false);
    expect(parse('q=&city=').present).toBe(false);
  });

  it('treats a non-positive or invalid max_price as absent', () => {
    expect(parse('max_price=0').maxPricePaisa).toBeNull();
    expect(parse('max_price=0').present).toBe(false);
    expect(parse('max_price=abc').maxPricePaisa).toBeNull();
    expect(parse('max_price=-5').maxPricePaisa).toBe(-5);
    expect(parse('max_price=-5').present).toBe(true);
  });
});

// SYS2-SF-002: a manual submit must mirror the executed query back into the
// URL, and clearing the price cap must drop max_price from it.
describe('marketplaceQueryString (SYS2-SF-002)', () => {
  it('serializes q/city/max_price in a canonical order', () => {
    expect(
      marketplaceQueryString({ q: 'kurta', city: 'Lahore', maxPricePaisa: 200000 })
    ).toBe('q=kurta&city=Lahore&max_price=200000');
  });

  it('trims inputs and omits empty values', () => {
    expect(marketplaceQueryString({ q: '  Lawn ', city: '  ', maxPricePaisa: null })).toBe('q=Lawn');
    expect(marketplaceQueryString({ q: '', city: 'Karachi', maxPricePaisa: null })).toBe(
      'city=Karachi'
    );
    expect(marketplaceQueryString({ q: '', city: '', maxPricePaisa: null })).toBe('');
  });

  it('omits a non-positive cap so clearing the filter removes max_price', () => {
    expect(marketplaceQueryString({ q: 'Lawn', city: '', maxPricePaisa: 0 })).toBe('q=Lawn');
    expect(marketplaceQueryString({ q: 'Lawn', city: '', maxPricePaisa: -5 })).toBe('q=Lawn');
  });

  it('round-trips through parseMarketplaceParams', () => {
    const qs = marketplaceQueryString({ q: 'kameez', city: 'Multan', maxPricePaisa: 50000 });
    expect(parseMarketplaceParams(new URLSearchParams(qs))).toEqual({
      q: 'kameez',
      city: 'Multan',
      maxPricePaisa: 50000,
      present: true
    });
  });

  it('encodes special characters', () => {
    expect(marketplaceQueryString({ q: 'a&b c', city: '', maxPricePaisa: null })).toBe(
      'q=a%26b+c'
    );
  });
});
