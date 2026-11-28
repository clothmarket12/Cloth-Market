// cs-02: posNetTaxPaisa taxes the DISCOUNTED net line amounts with the same
// Hamilton proration as packages/shared/src/tax.ts.
import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/tax.dart';

void main() {
  CartLine line(String variantId, int pricePaisa, int qty, {String taxClass = 'std'}) =>
      CartLine(
        productId: 'p',
        variantId: variantId,
        name: 'n',
        sku: 's',
        qty: qty,
        unitPricePaisa: pricePaisa,
        taxClass: taxClass,
      );

  test('cs-02: no discount matches CartLine.taxPaisa (net == gross)', () {
    final lines = [line('a', 100000, 1), line('b', 50000, 2, taxClass: 'textile')];
    expect(posNetTaxPaisa(lines, 0), lines.fold(0, (s, l) => s + l.taxPaisa));
  });

  test('cs-02: 20% discount taxes the net (shared/tax.ts golden vector)', () {
    expect(posNetTaxPaisa([line('a', 100000, 1)], 20000), 13600); // 17% of 80,000
  });

  test('cs-02: multi-line Hamilton proration sums exactly', () {
    final lines = [line('a', 100000, 2), line('b', 100000, 1, taxClass: 'textile')];
    expect(posNetTaxPaisa(lines, 60000), 27200); // 17% of 160,000 std net
  });

  test('cs-02: 100% discount taxes zero', () {
    expect(posNetTaxPaisa([line('a', 100000, 1)], 100000), 0);
  });

  test('cs-01: tenant rates apply to the net amount', () {
    final classes = [const TaxClassConfig(code: 'std', rateBps: 500)];
    expect(posNetTaxPaisa([line('a', 100000, 1)], 20000, classes), 4000); // 5% of 80,000
  });
}
