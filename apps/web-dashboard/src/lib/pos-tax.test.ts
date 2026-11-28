// cs-01 / cs-02: posTotals mirrors PosService.totals (pos.service.ts) — the
// shared calculateOrderTotals engine with BigInt half-up rounding, tenant
// rate_bps, and net-of-discount tax (the cs-02 decision).
import { describe, expect, it } from 'vitest';
import { posTaxPaisa, posTotals, type PosTaxLine } from './pos-tax';

const std = (unitPricePaisa: number, qty = 1, taxClass = 'std'): PosTaxLine => ({
  variantId: 'v',
  qty,
  unitPricePaisa,
  taxClass
});

describe('posTotals (cs-01, cs-02)', () => {
  it('matches the shared golden vector for a no-discount std cart (2x250000 → 85000)', () => {
    expect(posTaxPaisa([std(250000, 2)], null, null)).toBe(85000);
  });

  it('taxes at a custom tenant rate (rate_bps 1000 on 500000 gross → 50000)', () => {
    const classes = [{ code: 'std', rate_bps: 1000 }];
    expect(posTaxPaisa([std(250000, 2)], null, classes)).toBe(50000);
  });

  it('returns 0 for textile/zero classes', () => {
    expect(posTaxPaisa([std(100000, 1, 'textile')], null, null)).toBe(0);
    expect(posTaxPaisa([std(100000, 1, 'zero')], null, null)).toBe(0);
  });

  it('half-up rounding at the 50-paisa boundary (50 paisa @ std → 9)', () => {
    expect(posTaxPaisa([std(50)], null, null)).toBe(9);
  });

  it('is BigInt-safe for very large lines (10_000_000_000_001 @ std → 1_700_000_000_000)', () => {
    expect(posTaxPaisa([std(10_000_000_000_001)], null, null)).toBe(1_700_000_000_000);
  });

  it('falls back to the shared defaults for an empty classes list (100000 @ std → 17000)', () => {
    expect(posTaxPaisa([std(100000)], null, [])).toBe(17000);
  });

  it('cs-02: taxes the DISCOUNTED net — 20% off 100000 std → tax 13600, total 93600', () => {
    const totals = posTotals([std(100000)], { type: 'percent', value: 20 }, null);
    expect(totals.subtotalPaisa).toBe(100000);
    expect(totals.discountPaisa).toBe(20000);
    expect(totals.taxPaisa).toBe(13600);
    expect(totals.totalPaisa).toBe(93600);
  });

  it('cs-02: multi-line mixed classes match the server Hamilton proration', () => {
    // 2 std @ 100000 + 1 textile @ 100000, 20% off → std net 160000 → tax 27200.
    const totals = posTotals(
      [std(100000, 2), std(100000, 1, 'textile')],
      { type: 'percent', value: 20 },
      null
    );
    expect(totals.discountPaisa).toBe(60000);
    expect(totals.taxPaisa).toBe(27200);
    expect(totals.totalPaisa).toBe(240000 + 27200);
  });
});
