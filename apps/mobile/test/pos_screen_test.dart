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
import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/login_page.dart';
import 'package:clothmarket_mobile/screens/pos_screen.dart';
import 'package:clothmarket_mobile/tax.dart';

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
    api.userPhone = '03001234567';
    api.accessToken = null;
    api.refreshToken = null;
    api.taxClasses = defaultTaxClasses;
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

  testWidgets('POS search leaves the offline catalog cache union untouched (AUD-C1-028)',
      (WidgetTester tester) async {
    // A previously browsed product that is NOT part of the search results.
    const cachedProductJson = {
      'id': 'prod-cached',
      'name': 'Cached Kurta',
      'taxClass': 'zero',
      'status': 'active',
      'variants': [
        {
          'id': 'var-cached',
          'sku': 'CACHED-1',
          'pricePaisa': 100000,
          'stock': 3,
        }
      ],
    };
    await api.cacheCatalog([
      Product.fromJson(Map<String, dynamic>.from(cachedProductJson)),
    ]);
    final before = await api.loadCachedCatalog();
    final beforeSavedAt = await api.cachedCatalogSavedAt();
    expect(before.map((p) => p.id), ['prod-cached']);

    api.client = checkoutMock();
    await tester.pumpWidget(localizedApp(const PosScreen()));
    await tester.enterText(find.byType(TextField).first, 'KAM-TEST-1');
    await tester.tap(find.widgetWithText(FilledButton, 'Search'));
    await tester.pumpAndSettle();

    // Search results still render…
    expect(find.text('Test Kurta'), findsOneWidget);
    // …but the browsed cache (and its saved-at stamp) is unchanged: a
    // filtered lookup must not replace the cs-08 union with the results.
    final after = await api.loadCachedCatalog();
    final afterSavedAt = await api.cachedCatalogSavedAt();
    expect(after.map((p) => p.id), ['prod-cached']);
    expect(afterSavedAt, beforeSavedAt);
  });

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

  testWidgets('SYS-MOB-004: offline POS fallback never offers draft/archived cache rows',
      (WidgetTester tester) async {
    const active = {
      'id': 'prod-active',
      'name': 'Active Kurta',
      'taxClass': 'zero',
      'status': 'active',
      'variants': [
        {'id': 'var-a', 'sku': 'ACT-1', 'pricePaisa': 100000, 'stock': 3}
      ],
    };
    const draft = {
      'id': 'prod-draft',
      'name': 'Draft Kurta',
      'taxClass': 'zero',
      'status': 'draft',
      'variants': [
        {'id': 'var-d', 'sku': 'DRAFT-1', 'pricePaisa': 100000, 'stock': 3}
      ],
    };
    await api.cacheCatalog([
      Product.fromJson(Map<String, dynamic>.from(active)),
      Product.fromJson(Map<String, dynamic>.from(draft)),
    ]);

    api.client = MockClient((request) async {
      // Everything online fails -> the POS serves the offline catalog.
      return http.Response('{"message":"offline"}', 500,
          headers: {'content-type': 'application/json'});
    });

    await tester.pumpWidget(localizedApp(const PosScreen()));
    await tester.enterText(find.byType(TextField).first, 'Kurta');
    await tester.tap(find.widgetWithText(FilledButton, 'Search'));
    await tester.pumpAndSettle();

    expect(find.text('Active Kurta'), findsOneWidget);
    expect(find.text('Draft Kurta'), findsNothing);
  });

  testWidgets('SYS-MOB-005: a queued sale releases the abandoned server cart (hold)',
      (WidgetTester tester) async {
    final log = <String>[];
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
      if (request.method == 'POST' && path.endsWith('/hold')) {
        log.add('HOLD');
        return http.Response(jsonEncode({'id': 'cart-1', 'status': 'held'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        return http.Response('{"message":"down"}', 500,
            headers: {'content-type': 'application/json'});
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

    expect(log, ['HOLD']);
    expect(pendingSales.items, hasLength(1));
  });

  testWidgets('SYS-MOB-006: signing out with unsynced sales warns and can be cancelled',
      (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.method == 'POST' && request.url.path.endsWith('/auth/logout')) {
        return http.Response('{}', 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'GET' &&
          request.url.path.endsWith('/notifications/unread-count')) {
        return http.Response(jsonEncode({'count': 0}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{}', 200);
    });
    await pendingSales.enqueue(
      id: 'logout-pending',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 100000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
    );

    await tester.pumpWidget(localizedApp(const PosScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.logout));
    await tester.pumpAndSettle();
    expect(find.text('Unsynced sales for this shop'), findsOneWidget);
    expect(find.textContaining('will NOT sync'), findsOneWidget);

    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Unsynced sales for this shop'), findsNothing);
    expect(find.byType(PosScreen), findsOneWidget);

    // Confirming proceeds to the login screen (SYS5-MOB-003: sign-out now
    // routes to the email-2FA LoginPage, not the debug DevLoginScreen).
    await tester.tap(find.byIcon(Icons.logout));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign out anyway'));
    await tester.pumpAndSettle();
    expect(find.byType(LoginPage), findsOneWidget);
  });

  testWidgets('SYS-UX-014: the tax line names the applied class rate, not a hardcoded 17%',
      (WidgetTester tester) async {
    tester.view.physicalSize = const Size(1000, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    const stdProduct = {
      'id': 'prod-std',
      'name': 'Standard Kurta',
      'taxClass': 'std',
      'status': 'active',
      'variants': [
        {'id': 'var-std', 'sku': 'STD-1', 'pricePaisa': 100000, 'stock': 5}
      ],
    };
    api.taxClasses = [const TaxClassConfig(code: 'std', rateBps: 500)];
    api.client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path.endsWith('/products')) {
        return http.Response(
            jsonEncode({'data': [stdProduct], 'meta': {'total': 1}}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{}', 200,
          headers: {'content-type': 'application/json'});
    });

    await tester.pumpWidget(localizedApp(const PosScreen()));
    await tester.enterText(find.byType(TextField).first, 'STD-1');
    await tester.tap(find.widgetWithText(FilledButton, 'Search'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Add'));
    await tester.pumpAndSettle();

    // 5% (the tenant class rate), not the old hardcoded "17% GST".
    expect(find.textContaining('Tax (5% GST)'), findsOneWidget);
    expect(find.textContaining('17% GST'), findsNothing);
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
    // mob-25: receipt share/print and invoice void entry points.
    expect(find.widgetWithText(TextButton, 'Receipt'), findsOneWidget);
    expect(find.widgetWithText(TextButton, 'Void invoice'), findsOneWidget);
  });

  testWidgets('POS void invoice flow: app-bar entry -> PIN elevation -> void POST -> success', (WidgetTester tester) async {
    final voidCalls = <Map<String, String>>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'POST' && path.endsWith('/auth/pin/verify')) {
        return http.Response(jsonEncode({'elevation_token': 'tok-void-1'}),
            200, headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/void')) {
        voidCalls.add({
          'token': request.headers['x-elevation-token'] ?? '',
          'idem': request.headers['idempotency-key'] ?? '',
        });
        return http.Response(
            jsonEncode(
                {'id': 'i-1', 'number': 'INV-2026-00001', 'voided': true}),
            200, headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"not found"}', 404,
          headers: {'content-type': 'application/json'});
    });

    await tester.pumpWidget(localizedApp(const PosScreen()));
    // mob-25: PosScreen runs a periodic sync timer — bounded pumps instead
    // of pumpAndSettle (which never settles).
    Future<void> settle() async {
      for (var i = 0; i < 10; i += 1) {
        await tester.pump(const Duration(milliseconds: 250));
      }
    }

    await tester.tap(find.byIcon(Icons.block));
    await settle();
    expect(find.text('Void invoice'), findsWidgets); // dialog title + action

    final dialogFields = find.descendant(
        of: find.byType(AlertDialog), matching: find.byType(TextField));
    await tester.enterText(dialogFields.first, 'INV-2026-00001');
    await tester.tap(find.widgetWithText(FilledButton, 'Void invoice'));
    await settle();

    // Manager PIN dialog is now on top (ManagerPinDialog).
    final pinField = find.byWidgetPredicate(
        (w) => w is TextField && w.obscureText == true);
    expect(pinField, findsOneWidget);
    await tester.enterText(pinField, '1234');
    await tester.tap(find.text('Authorize'));
    await settle();

    expect(find.text('Invoice voided.'), findsOneWidget); // snackbar
    expect(find.byType(AlertDialog), findsNothing);
    expect(voidCalls, hasLength(1));
    expect(voidCalls.single['token'], 'tok-void-1');
    expect(voidCalls.single['idem'], isNotEmpty);
    expect(voidCalls.single['idem']!.length, 36); // uuid v4
  });

  testWidgets('POS void retries with a fresh PIN and the same idempotency key after PIN_REQUIRED', (WidgetTester tester) async {
    var pinCalls = 0;
    var voidCalls = 0;
    final voidTokens = <String>[];
    final voidIdem = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'POST' && path.endsWith('/auth/pin/verify')) {
        pinCalls += 1;
        return http.Response(
            jsonEncode({'elevation_token': 'tok-void-$pinCalls'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/void')) {
        voidCalls += 1;
        voidTokens.add(request.headers['x-elevation-token'] ?? '');
        voidIdem.add(request.headers['idempotency-key'] ?? '');
        if (voidCalls == 1) {
          return http.Response(
              jsonEncode({
                'code': 'PIN_REQUIRED',
                'message': 'Staff PIN required or elevation token already used'
              }),
              403, headers: {'content-type': 'application/json'});
        }
        return http.Response(
            jsonEncode(
                {'id': 'i-1', 'number': 'INV-2026-00001', 'voided': true}),
            200, headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"not found"}', 404,
          headers: {'content-type': 'application/json'});
    });

    await tester.pumpWidget(localizedApp(const PosScreen()));
    // mob-25: bounded pumps (PosScreen's periodic timer never settles).
    Future<void> settle() async {
      for (var i = 0; i < 10; i += 1) {
        await tester.pump(const Duration(milliseconds: 250));
      }
    }

    await tester.tap(find.byIcon(Icons.block));
    await settle();
    final dialogFields = find.descendant(
        of: find.byType(AlertDialog), matching: find.byType(TextField));
    await tester.enterText(dialogFields.first, 'INV-2026-00001');
    await tester.tap(find.widgetWithText(FilledButton, 'Void invoice'));
    await settle();
    final pinField = find.byWidgetPredicate(
        (w) => w is TextField && w.obscureText == true);
    await tester.enterText(pinField, '1234');
    await tester.tap(find.text('Authorize'));
    await settle();

    // First void consumed the token -> PIN re-prompt appears again.
    final pinFieldAgain = find.byWidgetPredicate(
        (w) => w is TextField && w.obscureText == true);
    expect(pinFieldAgain, findsOneWidget);
    await tester.enterText(pinFieldAgain, '1234');
    await tester.tap(find.text('Authorize'));
    await settle();

    expect(find.text('Invoice voided.'), findsOneWidget);
    expect(voidTokens, ['tok-void-1', 'tok-void-2']);
    expect(voidIdem, hasLength(2));
    expect(voidIdem[0], isNotEmpty);
    expect(voidIdem[0], voidIdem[1]); // retry reused the same key
  });

  testWidgets('SYS2-MOB-001: a business-conflict charge abandons the server cart',
      (WidgetTester tester) async {
    final log = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.endsWith('/products')) {
        return http.Response(
            jsonEncode({'data': [productJson], 'meta': {'total': 1}}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/hold')) {
        log.add('HOLD');
        return http.Response(jsonEncode({'id': 'cart-1', 'status': 'held'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        // 409 business conflict (not a 5xx): never queued, but the fresh cart
        // created for this attempt must still be released.
        return http.Response(
            jsonEncode({
              'code': 'STOCK_INSUFFICIENT',
              'message': 'Not enough stock'
            }),
            409,
            headers: {'content-type': 'application/json'});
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

    expect(log, ['HOLD']);
    expect(find.textContaining('Not enough stock'), findsOneWidget);
    // A business conflict is NOT queued for offline replay.
    expect(pendingSales.items, isEmpty);
  });

  testWidgets(
      'SYS2-MOB-003/CON-001: a fractional percent discount is rounded at parse time so the payload matches the displayed total',
      (WidgetTester tester) async {
    final discountValues = <int>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.endsWith('/products')) {
        return http.Response(
            jsonEncode({'data': [productJson], 'meta': {'total': 1}}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/discount')) {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        discountValues.add((body['value'] as num).toInt());
        return http.Response('{}', 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        // 150000 subtotal at the rounded 13% = 130500 net (taxClass zero).
        return http.Response(
            jsonEncode({
              'order': {
                'id': 'o-1',
                'number': 'ORD-2026-00001',
                'totalPaisa': 130500,
                'status': 'paid',
              },
              'invoice': {
                'id': 'i-1',
                'number': 'INV-2026-00001',
                'totalPaisa': 130500,
              },
              'total_paisa': 130500,
              'change_due_paisa': 0,
            }),
            200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"not found"}', 404,
          headers: {'content-type': 'application/json'});
    });

    await searchAndAdd(tester);

    // Discount field is the second TextField (search, value, phone, received).
    await tester.enterText(find.byType(TextField).at(1), '12.5');
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();

    // 13% (rounded at parse) of 150000 = 19500 discount -> 130500 total, and
    // the charge label is exactly the total the payload will be built from.
    expect(find.textContaining('Charge Rs 1,305.00'), findsOneWidget);

    await tester.tap(charge);
    await tester.pumpAndSettle();

    expect(discountValues, [13]);
    // Display and committed total agree -> no mismatch warning, no false
    // PRICE_CHANGED path later.
    expect(find.text('Sale complete'), findsOneWidget);
    expect(find.textContaining('Warning: the server recorded'), findsNothing);
  });

  testWidgets(
      'SYS2-MOB-002: a committed total that differs from the client net raises a warning',
      (WidgetTester tester) async {
    api.client = checkoutMock(
      checkoutBody: {
        'order': {
          'id': 'o-1',
          'number': 'ORD-2026-00001',
          'totalPaisa': 149000,
          'status': 'paid',
        },
        'invoice': {
          'id': 'i-1',
          'number': 'INV-2026-00001',
          'totalPaisa': 149000,
        },
        'total_paisa': 149000,
        'change_due_paisa': 0,
      },
    );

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
    expect(find.textContaining('Warning: the server recorded'), findsOneWidget);
    // The warning names both the committed total and the client net.
    expect(find.textContaining('at Rs 1,490.00'), findsOneWidget);
    expect(find.textContaining('received totals Rs 1,500.00'), findsOneWidget);
  });

  test('SYS2-MOB-002: loadTaxClasses refreshes stale data but is TTL-throttled',
      () async {
    // A unique tenant makes the freshness stamp start empty regardless of the
    // other tests that ran against the global ApiClient.
    api.tenantId = 'ttl-refresh-tenant';
    var calls = 0;
    api.client = MockClient((request) async {
      if (request.method == 'GET' &&
          request.url.path.endsWith('/pos/tax-classes')) {
        calls += 1;
        return http.Response(
            jsonEncode({
              'tax_classes': [
                {'code': 'std', 'rate_bps': 500},
              ]
            }),
            200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{}', 404,
          headers: {'content-type': 'application/json'});
    });

    await api.loadTaxClasses();
    expect(calls, 1);
    expect(api.taxClasses.single.rateBps, 500);

    // Tab activation inside the TTL window reuses the cached classes.
    await api.loadTaxClasses();
    expect(calls, 1);

    // force bypasses the window (explicit refresh / tenant change).
    await api.loadTaxClasses(force: true);
    expect(calls, 2);
  });

  testWidgets('SYS4-MOB-001: an invalid customer phone blocks charge until cleared',
      (WidgetTester tester) async {
    api.client = checkoutMock();
    await searchAndAdd(tester);
    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();

    // Customer phone — target by its hint, not its positional index (the
    // discount controls above it can add/remove fields across revisions).
    final phoneField = find.widgetWithText(TextField, '03001234567');
    await tester.enterText(phoneField, '0345'); // too short for PHONE_PATTERN
    await tester.pumpAndSettle();

    expect(tester.widget<FilledButton>(charge).onPressed, isNull);
    expect(find.textContaining('Customer phone is invalid'), findsOneWidget);

    // Clearing the optional field re-enables charge.
    await tester.enterText(phoneField, '');
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(charge).onPressed, isNotNull);
  });

  testWidgets(
      'SYS4-MOB-003: a comma-formatted amount discount commits the exact paisa online',
      (WidgetTester tester) async {
    final discountValues = <int>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.endsWith('/products')) {
        return http.Response(
            jsonEncode({'data': [productJson], 'meta': {'total': 1}}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/discount')) {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        discountValues.add((body['value'] as num).toInt());
        return http.Response('{}', 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        // 150000 net at the discounted total (taxClass zero).
        return http.Response(
            jsonEncode({
              'order': {
                'id': 'o-1',
                'number': 'ORD-2026-00001',
                'totalPaisa': 150000,
                'status': 'paid',
              },
              'invoice': {
                'id': 'i-1',
                'number': 'INV-2026-00001',
                'totalPaisa': 150000,
              },
              'total_paisa': 150000,
              'change_due_paisa': 0,
            }),
            200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"not found"}', 404,
          headers: {'content-type': 'application/json'});
    });

    await searchAndAdd(tester);
    // Add a second unit so the Rs 1,500 discount leaves a non-zero total.
    await tester.tap(find.widgetWithText(FilledButton, 'Add'));
    await tester.pumpAndSettle();

    // Switch the discount unit to rupees.
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Rupees').last);
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).at(1), '1,500');
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('Exact'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Exact'));
    await tester.pumpAndSettle();
    final charge = chargeButton();
    await tester.ensureVisible(charge);
    await tester.pumpAndSettle();

    expect(find.textContaining('Charge Rs 1,500.00'), findsOneWidget);

    await tester.tap(charge);
    await tester.pumpAndSettle();

    // The exact comma-aware paisa (150000), never `double * 100` of a
    // double.tryParse('1,500') == null -> 0.
    expect(discountValues, [150000]);
    expect(find.text('Sale complete'), findsOneWidget);
  });
}
