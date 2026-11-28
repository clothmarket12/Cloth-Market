import 'dart:math' as math;

/// cs-01: Dart port of packages/shared/src/tax.ts resolveTaxRateBps and the
/// PosService.totals rounding (pos.service.ts) so the mobile POS displays the
/// same totals the server records. Semantics mirror the shared helper exactly:
/// trim, '' -> 'std', non-empty classes win, then shared defaults, then 0 for
/// unknown codes.
class TaxClassConfig {
  const TaxClassConfig({required this.code, required this.rateBps, this.label});

  factory TaxClassConfig.fromJson(Map<String, dynamic> json) => TaxClassConfig(
        code: (json['code'] as String?)?.trim() ?? '',
        // Review fix: ROUND fractional rate_bps like the shared helper (Math.round),
        // never truncate — a tenant configured with 17.5 bps must display 18,
        // exactly what the server records.
        rateBps: (json['rate_bps'] as num?)?.round() ?? 0,
        label: json['label'] as String?,
      );

  final String code;
  final int rateBps;
  final String? label;
}

const defaultTaxClasses = <TaxClassConfig>[
  TaxClassConfig(code: 'std', rateBps: 1700, label: 'Standard GST (17%)'),
  TaxClassConfig(code: 'textile', rateBps: 0, label: 'Textile (0%)'),
  TaxClassConfig(code: 'zero', rateBps: 0, label: 'Zero-rated (0%)'),
];

int resolveTaxRateBps(String? taxClass, List<TaxClassConfig>? taxClasses) {
  final raw = taxClass ?? 'std';
  final code = raw.trim().isEmpty ? 'std' : raw.trim();
  if (taxClasses != null && taxClasses.isNotEmpty) {
    for (final c in taxClasses) {
      if (c.code == code) return math.max(0, c.rateBps);
    }
  }
  for (final c in defaultTaxClasses) {
    if (c.code == code) return c.rateBps;
  }
  return 0;
}

/// Half-up rounding, BigInt-safe: identical to
/// Number((BigInt(amount) * BigInt(rateBps) + 5000n) / 10000n).
int lineTaxPaisa(int amountPaisa, int rateBps) =>
    ((BigInt.from(amountPaisa) * BigInt.from(rateBps) + BigInt.from(5000)) ~/ BigInt.from(10000))
        .toInt();
