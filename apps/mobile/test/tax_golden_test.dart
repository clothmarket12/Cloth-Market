// cs-01: Dart tax helpers mirror the shared resolveTaxRateBps + PosService
// half-up rounding (apps/api/src/modules/pos/pos.service.ts).
import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/tax.dart';

CartLine line(String taxClass, int pricePaisa, {int qty = 1}) => CartLine(
      productId: 'p',
      variantId: 'v',
      name: 'n',
      sku: 's',
      qty: qty,
      unitPricePaisa: pricePaisa,
      taxClass: taxClass,
    );

void main() {
  group('resolveTaxRateBps (cs-01)', () {
    test('custom tenant classes win over the shared defaults', () {
      final classes = [const TaxClassConfig(code: 'std', rateBps: 500)];
      expect(resolveTaxRateBps('std', classes), 500);
    });

    test('null/empty classes fall back to 1700 for std', () {
      expect(resolveTaxRateBps('std', null), 1700);
      expect(resolveTaxRateBps('std', <TaxClassConfig>[]), 1700);
    });

    test('null or blank code resolves to std', () {
      expect(resolveTaxRateBps(null, null), 1700);
      expect(resolveTaxRateBps('   ', null), 1700);
      expect(resolveTaxRateBps('std', null), 1700);
    });

    test('unknown codes resolve to 0; textile/zero resolve to 0', () {
      expect(resolveTaxRateBps('mystery', null), 0);
      expect(resolveTaxRateBps('textile', null), 0);
      expect(resolveTaxRateBps('zero', null), 0);
    });

    test('fromJson rounds fractional rate_bps like the shared helper', () {
      final tc = TaxClassConfig.fromJson({'code': 'lux', 'rate_bps': 17.5});
      expect(tc.code, 'lux');
      expect(tc.rateBps, 18);
    });
  });

  group('lineTaxPaisa (cs-01)', () {
    test('100000 @ 1700 bps → 17000', () {
      expect(lineTaxPaisa(100000, 1700), 17000);
    });

    test('50 @ 1700 bps → 9 (half-up boundary)', () {
      expect(lineTaxPaisa(50, 1700), 9);
    });

    test('100000 @ 500 bps → 5000', () {
      expect(lineTaxPaisa(100000, 500), 5000);
    });

    test('0 bps → 0', () {
      expect(lineTaxPaisa(100000, 0), 0);
    });

    test('BigInt-safe large vector', () {
      expect(lineTaxPaisa(10000000000001, 1700), 1700000000000);
    });
  });

  group('CartLine.taxPaisaWith (cs-01)', () {
    test('uses the custom class rate when provided', () {
      final classes = [const TaxClassConfig(code: 'std', rateBps: 500)];
      expect(line('std', 100000).taxPaisaWith(classes), 5000);
    });

    test('falls back to the shared default (17%) with null classes', () {
      expect(line('std', 100000).taxPaisaWith(null), 17000);
      expect(line('textile', 100000).taxPaisaWith(null), 0);
    });
  });
}
