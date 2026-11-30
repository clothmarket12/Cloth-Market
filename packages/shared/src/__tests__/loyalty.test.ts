import { describe, expect, it } from 'vitest';
import {
  EARN_DIVISOR_PAISA,
  PAISA_PER_POINT,
  applyLoyaltyRedemption,
} from '../index.js';

describe('loyalty constants', () => {
  it('match the server dev rates (Rs 100 earn, Rs 1 per point)', () => {
    expect(EARN_DIVISOR_PAISA).toBe(10000);
    expect(PAISA_PER_POINT).toBe(100);
  });
});

describe('applyLoyaltyRedemption (mirror of PosService.checkout F-005 cap)', () => {
  it('redeems the requested points and subtracts the paisa value', () => {
    expect(applyLoyaltyRedemption(300000, 10)).toEqual({
      maxNeededPoints: 3000,
      effectivePoints: 10,
      redeemedPaisa: 1000,
      payableTotalPaisa: 299000
    });
  });
  it('caps at ceil(total / PAISA_PER_POINT) so excess points are never burned', () => {
    expect(applyLoyaltyRedemption(500, 999)).toEqual({
      maxNeededPoints: 5,
      effectivePoints: 5,
      redeemedPaisa: 500,
      payableTotalPaisa: 0
    });
  });
  it('full redemption leaves a zero payable total', () => {
    expect(applyLoyaltyRedemption(1000, 10).payableTotalPaisa).toBe(0);
  });
  it('never discounts below zero', () => {
    expect(applyLoyaltyRedemption(0, 10).payableTotalPaisa).toBe(0);
  });
  it('floors fractional requests and ignores negatives', () => {
    expect(applyLoyaltyRedemption(300000, 7.9).effectivePoints).toBe(7);
    expect(applyLoyaltyRedemption(300000, -5).effectivePoints).toBe(0);
  });
  it('SYS-API-001: prices the redemption at the supplied per-tenant rate', () => {
    // paisaPerPoint = 50: 5000 paisa covers 100 points; 10 points = 500 paisa.
    expect(applyLoyaltyRedemption(5000, 10, 50)).toEqual({
      maxNeededPoints: 100,
      effectivePoints: 10,
      redeemedPaisa: 500,
      payableTotalPaisa: 4500
    });
    // An invalid rate falls back to the default constant.
    expect(applyLoyaltyRedemption(1000, 5, 0).redeemedPaisa).toBe(500);
  });
  it('matches the server branch order for a discounted order (baseTotal is post-discount total)', () => {
    // POS: maxNeededPoints = ceil(baseTotalPaisa / PAISA_PER_POINT) where
    // baseTotalPaisa already includes discount + tax.
    expect(applyLoyaltyRedemption(150, 1)).toEqual({
      maxNeededPoints: 2,
      effectivePoints: 1,
      redeemedPaisa: 100,
      payableTotalPaisa: 50
    });
  });
});
