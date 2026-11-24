export interface TaxClassConfig {
  code: string;
  rate_bps: number;
  label?: string;
}

export interface OrderTaxLineInput {
  variantId?: string;
  qty: number;
  unitPricePaisa: number;
  taxClass?: string;
}

export interface OrderTaxDiscountInput {
  type: 'percent' | 'amount';
  value: number;
}

export interface CalculatedTaxLine {
  variantId?: string;
  qty: number;
  unitPricePaisa: number;
  taxClass: string;
  rateBps: number;
  grossPaisa: number;
  discountPaisa: number;
  netPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
}

export interface TaxBreakdownEntry {
  taxClass: string;
  rateBps: number;
  taxablePaisa: number;
  amountPaisa: number;
}

export interface OrderTotalsResult {
  subtotalPaisa: number;
  discountPaisa: number;
  netSubtotalPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
  lines: CalculatedTaxLine[];
  taxBreakdown: TaxBreakdownEntry[];
}

export const DEFAULT_TAX_CLASSES: readonly TaxClassConfig[] = [
  { code: 'std', rate_bps: 1700, label: 'Standard GST (17%)' },
  { code: 'textile', rate_bps: 0, label: 'Textile (0%)' },
  { code: 'zero', rate_bps: 0, label: 'Zero-rated (0%)' },
] as const;

export function resolveTaxRateBps(
  taxClass: string | undefined,
  taxClasses?: readonly TaxClassConfig[] | null,
): number {
  const code = (taxClass || 'std').trim() || 'std';
  if (Array.isArray(taxClasses) && taxClasses.length > 0) {
    const entry = taxClasses.find((c) => c.code === code);
    if (entry && Number.isFinite(entry.rate_bps)) {
      return Math.max(0, Math.round(entry.rate_bps));
    }
  }
  const fallback = DEFAULT_TAX_CLASSES.find((c) => c.code === code);
  return fallback ? fallback.rate_bps : 0;
}

export function calculateOrderTotals(
  lines: readonly OrderTaxLineInput[],
  taxClasses?: readonly TaxClassConfig[] | null,
  discount?: OrderTaxDiscountInput | null,
): OrderTotalsResult {
  const normalized = lines.map((line) => {
    const qty = Number.isFinite(line.qty) ? Math.max(0, Math.round(line.qty)) : 0;
    const unitPricePaisa = Number.isFinite(line.unitPricePaisa)
      ? Math.max(0, Math.round(line.unitPricePaisa))
      : 0;
    const taxClass = (line.taxClass || 'std').trim() || 'std';
    const grossPaisa = unitPricePaisa * qty;
    return {
      variantId: line.variantId,
      qty,
      unitPricePaisa,
      taxClass,
      grossPaisa,
    };
  });

  const subtotalPaisa = normalized.reduce((acc, l) => acc + l.grossPaisa, 0);

  let discountPaisa = 0;
  if (discount && Number.isFinite(discount.value) && discount.value > 0 && subtotalPaisa > 0) {
    if (discount.type === 'percent') {
      const pct = Math.max(0, Math.min(100, discount.value));
      discountPaisa = Math.round((subtotalPaisa * pct) / 100);
    } else {
      discountPaisa = Math.max(0, Math.min(Math.round(discount.value), subtotalPaisa));
    }
  }

  // Hamilton (largest-remainder) proration so sum(lineDiscounts) === discountPaisa
  const lineDiscounts = new Array<number>(normalized.length).fill(0);
  if (discountPaisa > 0 && subtotalPaisa > 0 && normalized.length > 0) {
    if (discountPaisa >= subtotalPaisa) {
      for (let i = 0; i < normalized.length; i += 1) {
        lineDiscounts[i] = normalized[i].grossPaisa;
      }
    } else {
      const totalBi = BigInt(subtotalPaisa);
      const discountBi = BigInt(discountPaisa);
      const rems = new Array<bigint>(normalized.length).fill(0n);
      let baseSum = 0;
      for (let i = 0; i < normalized.length; i += 1) {
        const num = BigInt(normalized[i].grossPaisa) * discountBi;
        const base = Number(num / totalBi);
        lineDiscounts[i] = base;
        rems[i] = num % totalBi;
        baseSum += base;
      }
      const leftover = discountPaisa - baseSum;
      if (leftover > 0) {
        const order = normalized
          .map((_, idx) => idx)
          .sort((a, b) => (rems[b] > rems[a] ? 1 : rems[b] < rems[a] ? -1 : a - b));
        for (let k = 0; k < leftover && k < order.length; k += 1) {
          lineDiscounts[order[k]] += 1;
        }
      }
    }
  }

  const breakdownMap = new Map<string, TaxBreakdownEntry>();
  let taxPaisa = 0;

  const calculatedLines: CalculatedTaxLine[] = normalized.map((l, idx) => {
    const lineDiscount = lineDiscounts[idx];
    const netPaisa = l.grossPaisa - lineDiscount;
    const rateBps = resolveTaxRateBps(l.taxClass, taxClasses);
    const lineTax = Number((BigInt(netPaisa) * BigInt(rateBps) + 5000n) / 10000n);
    const totalPaisa = netPaisa + lineTax;
    taxPaisa += lineTax;

    const existing = breakdownMap.get(l.taxClass);
    if (existing) {
      existing.taxablePaisa += netPaisa;
      existing.amountPaisa += lineTax;
    } else {
      breakdownMap.set(l.taxClass, {
        taxClass: l.taxClass,
        rateBps,
        taxablePaisa: netPaisa,
        amountPaisa: lineTax,
      });
    }

    return {
      ...(l.variantId !== undefined ? { variantId: l.variantId } : {}),
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      taxClass: l.taxClass,
      rateBps,
      grossPaisa: l.grossPaisa,
      discountPaisa: lineDiscount,
      netPaisa,
      taxPaisa: lineTax,
      totalPaisa,
    };
  });

  const netSubtotalPaisa = subtotalPaisa - discountPaisa;
  return {
    subtotalPaisa,
    discountPaisa,
    netSubtotalPaisa,
    taxPaisa,
    totalPaisa: netSubtotalPaisa + taxPaisa,
    lines: calculatedLines,
    taxBreakdown: Array.from(breakdownMap.values()),
  };
}
