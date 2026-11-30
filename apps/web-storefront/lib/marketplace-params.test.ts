import { describe, expect, it } from 'vitest';
import { parseMarketplaceParams } from './marketplace-params';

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
