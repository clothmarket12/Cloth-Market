import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAX_CLASSES,
  calculateOrderTotals,
  resolveTaxRateBps,
  type OrderTaxDiscountInput,
  type OrderTaxLineInput,
  type TaxClassConfig,
} from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'golden-vectors.json'), 'utf8'),
) as {
  calculateOrderTotals: Array<{
    name: string;
    lines: OrderTaxLineInput[];
    taxClasses: TaxClassConfig[] | null;
    discount: OrderTaxDiscountInput | null;
    expected: {
      subtotalPaisa: number;
      discountPaisa: number;
      netSubtotalPaisa: number;
      taxPaisa: number;
      totalPaisa: number;
      lineDiscounts?: number[];
      lineNets?: number[];
      lineTaxes?: number[];
    };
  }>;
};

describe('tax & order totals calculation', () => {
  it.each(vectors.calculateOrderTotals)('golden vector: $name', (vec) => {
    const res = calculateOrderTotals(vec.lines, vec.taxClasses, vec.discount);
    expect(res.subtotalPaisa).toBe(vec.expected.subtotalPaisa);
    expect(res.discountPaisa).toBe(vec.expected.discountPaisa);
    expect(res.netSubtotalPaisa).toBe(vec.expected.netSubtotalPaisa);
    expect(res.taxPaisa).toBe(vec.expected.taxPaisa);
    expect(res.totalPaisa).toBe(vec.expected.totalPaisa);

    if (vec.expected.lineDiscounts) {
      expect(res.lines.map((l) => l.discountPaisa)).toEqual(vec.expected.lineDiscounts);
    }
    if (vec.expected.lineNets) {
      expect(res.lines.map((l) => l.netPaisa)).toEqual(vec.expected.lineNets);
    }
    if (vec.expected.lineTaxes) {
      expect(res.lines.map((l) => l.taxPaisa)).toEqual(vec.expected.lineTaxes);
    }
  });

  it('clamps flat amount discount exceeding subtotal to Rs 0 checkout', () => {
    const res = calculateOrderTotals(
      [{ qty: 2, unitPricePaisa: 50000, taxClass: 'std' }],
      DEFAULT_TAX_CLASSES,
      { type: 'amount', value: 999999 },
    );
    expect(res.subtotalPaisa).toBe(100000);
    expect(res.discountPaisa).toBe(100000);
    expect(res.netSubtotalPaisa).toBe(0);
    expect(res.taxPaisa).toBe(0);
    expect(res.totalPaisa).toBe(0);
  });

  it('resolves unknown tax classes to 0 bps and empty config to defaults', () => {
    expect(resolveTaxRateBps('std', [])).toBe(1700);
    expect(resolveTaxRateBps('std', [{ code: 'std', rate_bps: 0 }])).toBe(0);
    expect(resolveTaxRateBps('exempt', DEFAULT_TAX_CLASSES)).toBe(0);
  });

  it('preserves exact sum invariants across varied line counts and discounts', () => {
    const sampleLines: OrderTaxLineInput[] = [
      { variantId: 'a', qty: 3, unitPricePaisa: 12345, taxClass: 'std' },
      { variantId: 'b', qty: 1, unitPricePaisa: 99999, taxClass: 'textile' },
      { variantId: 'c', qty: 7, unitPricePaisa: 777, taxClass: 'std' },
      { variantId: 'd', qty: 2, unitPricePaisa: 5005, taxClass: 'zero' },
    ];
    for (const discount of [
      null,
      { type: 'percent' as const, value: 13 },
      { type: 'amount' as const, value: 17777 },
      { type: 'amount' as const, value: 1 },
    ]) {
      const res = calculateOrderTotals(sampleLines, DEFAULT_TAX_CLASSES, discount);
      const sumDisc = res.lines.reduce((acc, l) => acc + l.discountPaisa, 0);
      const sumTax = res.lines.reduce((acc, l) => acc + l.taxPaisa, 0);
      const sumNet = res.lines.reduce((acc, l) => acc + l.netPaisa, 0);
      const sumBreakdownTax = res.taxBreakdown.reduce((acc, b) => acc + b.amountPaisa, 0);
      expect(sumDisc).toBe(res.discountPaisa);
      expect(sumNet).toBe(res.netSubtotalPaisa);
      expect(sumTax).toBe(res.taxPaisa);
      expect(sumBreakdownTax).toBe(res.taxPaisa);
      expect(res.totalPaisa).toBe(res.netSubtotalPaisa + res.taxPaisa);
    }
  });

  it('avoids IEEE-754 overflow in BigInt Hamilton proration and per-line tax (F-020-PRORATION-NEGATIVE-NET)', () => {
    // Reproduces Challenger 2 cart #1071 (subtotal = 509129427, 100% discount)
    const cart1071: OrderTaxLineInput[] = [
      { variantId: 'v-0', qty: 50, unitPricePaisa: 1304643 },
      { variantId: 'v-1', qty: 2, unitPricePaisa: 1214695, taxClass: 'unknown_code' },
      { variantId: 'v-4', qty: 13, unitPricePaisa: 113461 },
      { variantId: 'v-5', qty: 42, unitPricePaisa: 1872369, taxClass: 'unknown_code' },
      { variantId: 'v-6', qty: 43, unitPricePaisa: 1998993, taxClass: 'std' },
      { variantId: 'v-7', qty: 29, unitPricePaisa: 616954, taxClass: 'textile' },
      { variantId: 'v-10', qty: 30, unitPricePaisa: 1902450 },
      { variantId: 'v-11', qty: 36, unitPricePaisa: 1047298, taxClass: '' },
      { variantId: 'v-12', qty: 43, unitPricePaisa: 1838557, taxClass: 'unknown_code' },
      { variantId: 'v-13', qty: 40, unitPricePaisa: 247064 },
      { variantId: 'v-14', qty: 27, unitPricePaisa: 1631704, taxClass: 'unknown_code' },
      { variantId: 'v-15', qty: 1, unitPricePaisa: 812473, taxClass: 'unknown_code' },
      { variantId: 'v-16', qty: 27, unitPricePaisa: 794275, taxClass: 'custom_5' },
      { variantId: 'v-17', qty: 7, unitPricePaisa: 927075, taxClass: 'textile' },
      { variantId: 'v-18', qty: 9, unitPricePaisa: 109429, taxClass: 'custom_5' },
    ];
    const res100 = calculateOrderTotals(cart1071, null, { type: 'percent', value: 100 });
    expect(res100.subtotalPaisa).toBe(509129427);
    expect(res100.discountPaisa).toBe(509129427);
    expect(res100.netSubtotalPaisa).toBe(0);
    expect(res100.taxPaisa).toBe(0);
    expect(res100.totalPaisa).toBe(0);
    expect(res100.lines.every((l) => l.netPaisa === 0 && l.totalPaisa === 0)).toBe(true);
    expect(res100.lines.reduce((acc, l) => acc + l.discountPaisa, 0)).toBe(res100.discountPaisa);

    // Partial wholesale discount where grossPaisa * discountPaisa > Number.MAX_SAFE_INTEGER
    const res99 = calculateOrderTotals(cart1071, DEFAULT_TAX_CLASSES, {
      type: 'amount',
      value: 500000000,
    });
    expect(res99.lines.every((l) => l.netPaisa >= 0 && l.totalPaisa >= 0)).toBe(true);
    expect(res99.lines.reduce((acc, l) => acc + l.discountPaisa, 0)).toBe(500000000);
    expect(res99.lines.reduce((acc, l) => acc + l.netPaisa, 0)).toBe(res99.netSubtotalPaisa);

    // Large wholesale line where netPaisa * rateBps > Number.MAX_SAFE_INTEGER
    const largeRes = calculateOrderTotals(
      [{ variantId: 'big', qty: 1, unitPricePaisa: 10_000_000_000_001, taxClass: 'std' }],
      DEFAULT_TAX_CLASSES,
    );
    // (10000000000001 * 1700 + 5000) / 10000 = 1700000000000.67 -> 1700000000000
    expect(largeRes.taxPaisa).toBe(1_700_000_000_000);
  });
});
