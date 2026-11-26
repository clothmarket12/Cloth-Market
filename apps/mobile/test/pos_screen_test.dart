// Widget tests for the POS money path (cycle-5 QA): search → add → charge,
// plus the 409 conflict surface. Uses a mocked http.Client exactly like
// returns_screen_test.dart.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/pos_screen.dart';

import 'localized_app.dart';

const productJson = {
  'id': 'prod-1',
  'name': 'Test Kurta',
  'taxClass': 'zero',
  'status': 'active',
  'brand': 'ClothMarket',
  'variants': [
    {
      'id': 'var-1',
      'sku': 'KAM-TEST-1',
      'size': 'M',
      'color': 'Red',
      'pricePaisa': 150000,
      'stock': 5,
      'lowStockThreshold': 2,
    }
  ],
};

MockClient checkoutMock({int checkoutStatus = 200, Map<String, dynamic>? checkoutBody}) {
  return MockClient((request) async {
    final path = request.url.path;
    if (request.method == 'GET' && path.endsWith('/products')) {
      return http.Response(
        jsonEncode({
          'data': [productJson],
          'meta': {'total': 1},
        }),
        200,
        headers: {'content-type': 'application/json'},
      );
    }
    if (request.method == 'POST' && path.endsWith('/pos/carts')) {
      return http.Response(jsonEncode({'id': 'cart-1'}), 201,
          headers: {'content-type': 'application/json'});
    }
    if (request.method == 'POST' && path.endsWith('/items')) {
      return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
          headers: {'content-type': 'application/json'});
    }
    if (request.method == 'POST' && path.endsWith('/checkout')) {
      if (checkoutStatus == 200) {
        return http.Response(
          jsonEncode(checkoutBody ??
              {
                'order': {
                  'id': 'o-1',
                  'number': 'ORD-2026-00001',
                  'totalPaisa': 150000,
                  'paidPaisa': 150000,
                  'status': 'paid',
                  'source': 'pos',
                },
                'invoice': {
                  'id': 'i-1',
                  'number': 'INV-2026-00001',
                  'totalPaisa': 150000,
                  'type': 'invoice',
                },
                'change_due_paisa': 0,
              }),
          checkoutStatus,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response(
        jsonEncode({
          'code': 'CHECKOUT_IN_PROGRESS',
          'message': 'Checkout already in progress for this cart',
        }),
        checkoutStatus,
        headers: {'content-type': 'application/json'},
      );
    }
    return http.Response('{"message":"not found"}', 404,
        headers: {'content-type': 'application/json'});
  });
}

Finder chargeButton() => find.byWidgetPredicate(
      (w) => w is FilledButton && w.child is Text && (w.child as Text).data!.startsWith('Charge'),
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.clear();
    api.tenantId = '11111111-1111-4111-8111-111111111111';
    api.userId = '00000000-0000-4000-8000-000000000002';
    api.accessToken = null;
    api.refreshToken = null;
  });

  Future<void> searchAndAdd(WidgetTester tester) async {
    await tester.pumpWidget(localizedApp(const PosScreen()));
    await tester.enterText(find.byType(TextField).first, 'KAM-TEST-1');
    await tester.tap(find.widgetWithText(FilledButton, 'Search'));
    await tester.pumpAndSettle();
    expect(find.text('Test Kurta'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Add'));
    await tester.pumpAndSettle();
    // Cart line shows the product SKU.
    expect(find.textContaining('KAM-TEST-1'), findsWidgets);
  }

  testWidgets('POS search → add → charge completes a sale', (WidgetTester tester) async {
    api.client = checkoutMock();

    await searchAndAdd(tester);

    // Fund the sale exactly, then charge (controls sit below the fold).
    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(charge).onPressed, isNotNull);
    await tester.tap(charge);
    await tester.pumpAndSettle();

    expect(find.text('Sale complete'), findsOneWidget);
  });

  testWidgets('POS checkout 409 surfaces the conflict message instead of crashing', (WidgetTester tester) async {
    api.client = checkoutMock(checkoutStatus: 409);

    await searchAndAdd(tester);

    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();
    await tester.tap(charge);
    await tester.pumpAndSettle();

    expect(find.textContaining('in progress'), findsOneWidget);
  });

  testWidgets('POS charge that commits server-side but loses its response recovers via idempotency probe', (WidgetTester tester) async {
    // The checkout request itself dies mid-flight, but the server committed the
    // sale. The hash-agnostic probe must confirm it instead of queueing the
    // sale for offline replay (mob-03 / 0.19).
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.endsWith('/products')) {
        return http.Response(
          jsonEncode({
            'data': [productJson],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        throw http.ClientException('Connection closed before response');
      }
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        return http.Response(
          jsonEncode({
            'status': 'completed',
            'receipt': {
              'order': {'id': 'o-1', 'number': 'ORD-2026-00001', 'totalPaisa': 150000},
              'invoice': {'id': 'i-1', 'number': 'INV-2026-00001', 'totalPaisa': 150000},
              'change_due_paisa': 0,
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"message":"not found"}', 404,
          headers: {'content-type': 'application/json'});
    });

    await searchAndAdd(tester);

    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();
    await tester.tap(charge);
    await tester.pumpAndSettle();

    expect(find.text('Sale complete'), findsOneWidget);
    expect(pendingSales.items, isEmpty);
  });
}
