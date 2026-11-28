import { calculateOrderTotals, type TaxClassConfig } from '@clothmarket/shared';

export interface PosTaxLine {
  variantId: string;
  qty: number;
  unitPricePaisa: number;
  taxClass?: string;
}

/**
 * cs-01 / cs-02: POS preview totals from the SAME calculator the server
 * records — PosService.totals feeds cart lines + tenant tax classes into
 * @clothmarket/shared calculateOrderTotals (pos.service.ts) and then re-
 * asserts the per-line tax with the identical BigInt half-up formula.
 * Tax is assessed on the DISCOUNTED net line amounts (net-of-discount
 * decision, cs-02) with Hamilton proration — displayed == recorded for every
 * rate and discount. null/empty taxClasses falls back to the shared
 * DEFAULT_TAX_CLASSES inside resolveTaxRateBps, matching the server for
 * tenants on the default config.
 */
export function posTotals(
  lines: readonly PosTaxLine[],
  discount: { type: 'percent' | 'amount'; value: number } | null,
  taxClasses: readonly TaxClassConfig[] | null
): {
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
} {
  const r = calculateOrderTotals(
    lines.map((l) => ({
      variantId: l.variantId,
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      taxClass: l.taxClass ?? 'std'
    })),
    taxClasses,
    discount
  );
  return {
    subtotalPaisa: r.subtotalPaisa,
    discountPaisa: r.discountPaisa,
    taxPaisa: r.taxPaisa,
    totalPaisa: r.totalPaisa
  };
}

/** cs-01 convenience: total tax paisa for a cart (see posTotals). */
export function posTaxPaisa(
  lines: readonly PosTaxLine[],
  discount: { type: 'percent' | 'amount'; value: number } | null,
  taxClasses: readonly TaxClassConfig[] | null
): number {
  return posTotals(lines, discount, taxClasses).taxPaisa;
}
