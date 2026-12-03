import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/main.dart';
import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/offline_queue.dart';

void main() {
  testWidgets('app boots to the simplified login screen (FR-AUTH-LOGIN)', (WidgetTester tester) async {
    await tester.pumpWidget(const ClothMarketApp());
    expect(find.text('ClothMarket POS'), findsOneWidget);
    expect(find.text('Login'), findsOneWidget);
    expect(find.text('Remember me'), findsOneWidget);
    expect(find.text('Forgot password?'), findsOneWidget);
    expect(find.text('Create account'), findsOneWidget);
  });

  test('PendingSale preserves tenantId, unitPricePaisa, status, and lastError (F-04)', () {
    final sale = PendingSale(
      id: 'idem-1',
      tenantId: '11111111-1111-4111-8111-111111111111',
      deviceId: 'flutter-pos-device',
      items: [
        {
          'variantId': 'v-1',
          'sku': 'SKU-1',
          'name': 'Kameez',
          'qty': 2,
          'unitPricePaisa': 150000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 351000},
      ],
      createdAt: '2026-01-01T00:00:00Z',
      status: 'failed',
      lastError: 'ApiException(409): STOCK_INSUFFICIENT',
    );
    final roundTrip = PendingSale.fromJson(sale.toJson());
    expect(roundTrip.id, 'idem-1');
    expect(roundTrip.tenantId, '11111111-1111-4111-8111-111111111111');
    expect(roundTrip.items.first['unitPricePaisa'], 150000);
    expect(roundTrip.status, 'failed');
    expect(roundTrip.lastError, contains('STOCK_INSUFFICIENT'));
  });

  test('CartLine applies 17% GST on std taxClass and 0% on textile/zero (F-03)', () {
    final stdLine = CartLine(
      productId: 'p1',
      variantId: 'v1',
      name: 'P1',
      sku: 'S1',
      qty: 1,
      unitPricePaisa: 100000,
      taxClass: 'std',
    );
    final zeroLine = CartLine(
      productId: 'p1',
      variantId: 'v1',
      name: 'P2',
      sku: 'S1',
      qty: 1,
      unitPricePaisa: 100000,
      taxClass: 'zero',
    );
    expect(stdLine.taxPaisa, 17000);
    expect(zeroLine.taxPaisa, 0);
  });

  test('CartLine preserves maxStock and Order parses codFlag (H-14, H-15)', () {
    final line = CartLine(
      productId: 'p-stock',
      variantId: 'v-stock',
      name: 'Kurta',
      sku: 'KUR-1',
      qty: 1,
      unitPricePaisa: 250000,
      maxStock: 4,
    );
    expect(line.maxStock, 4);

    final order = Order.fromJson({
      'id': 'ord-1',
      'number': 'ORD-2026-000099',
      'status': 'shipped',
      'totalPaisa': 250000,
      'paidPaisa': 0,
      'codFlag': true,
      'source': 'storefront',
    });
    expect(order.codFlag, isTrue);
  });
}
