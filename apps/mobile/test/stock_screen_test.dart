import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/screens/stock_screen.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    // SYS5-MOB-006: the PIN dialog pre-fills the signed-in user's phone.
    api.userPhone = '03001234567';
  });

  final mockProducts = [
    {
      'id': 'prod-1',
      'name': 'Cotton Kurti',
      'brand': 'Khaadi',
      'taxClass': 'std',
      'status': 'active',
      'variants': [
        {
          'id': 'var-1',
          'sku': 'KURTI-S',
          'pricePaisa': 180000,
          'stock': 2,
          'lowStockThreshold': 5,
          'size': 'S',
          'color': 'Blue',
        },
        {
          'id': 'var-2',
          'sku': 'KURTI-M',
          'pricePaisa': 180000,
          'stock': 12,
          'lowStockThreshold': 5,
          'size': 'M',
          'color': 'Blue',
        },
      ],
    },
  ];

  testWidgets('StockScreen renders variants with stock badges and low stock alerts', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': mockProducts, 'total': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const StockScreen()),
    );
    await tester.pumpAndSettle();

    expect(find.text('Inventory & Stock'), findsOneWidget);
    expect(find.text('Cotton Kurti'), findsOneWidget);
    expect(find.text('Khaadi'), findsOneWidget);

    // Verify variant rows
    expect(find.text('KURTI-S'), findsOneWidget);
    expect(find.text('KURTI-M'), findsOneWidget);

    // Verify low stock badge on KURTI-S
    expect(find.text('2 left (Low)'), findsOneWidget);
    // Verify normal stock badge on KURTI-M
    expect(find.text('12 in stock'), findsOneWidget);
  });

  testWidgets('StockScreen opens adjustment dialog with presets and projected stock', (WidgetTester tester) async {
    bool adjustCalled = false;

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': mockProducts, 'total': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.contains('/stock/adjust')) {
        adjustCalled = true;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['delta'], 5);
        expect(body['reason'], 'count_adjustment');
        return http.Response(
          jsonEncode({'success': true}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const StockScreen()),
    );
    await tester.pumpAndSettle();

    // Tap Adjust on first variant
    await tester.tap(find.widgetWithText(OutlinedButton, 'Adjust').first);
    await tester.pumpAndSettle();

    // Dialog title
    expect(find.text('Adjust Stock: KURTI-S'), findsOneWidget);
    expect(find.text('Current Stock: 2'), findsOneWidget);

    // Tap +5 preset chip
    await tester.tap(find.widgetWithText(ChoiceChip, '+5'));
    await tester.pumpAndSettle();

    // Verify projected stock text updated
    expect(find.text('Projected Stock: 2 → 7'), findsOneWidget);

    // Apply adjustment
    await tester.tap(find.widgetWithText(FilledButton, 'Apply'));
    await tester.pumpAndSettle();

    expect(adjustCalled, isTrue);
  });

  testWidgets('StockScreen negative stock adjustment prompts Manager PIN', (WidgetTester tester) async {
    bool pinVerifyCalled = false;
    bool adjustCalled = false;

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': mockProducts, 'total': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/auth/pin/verify')) {
        pinVerifyCalled = true;
        return http.Response(
          jsonEncode({'elevation_token': 'manager-token-555'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.contains('/stock/adjust')) {
        adjustCalled = true;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['delta'], -5);
        expect(body['allow_negative'], isTrue);
        expect(request.headers['x-elevation-token'], 'manager-token-555');
        return http.Response(
          jsonEncode({'success': true}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const StockScreen()),
    );
    await tester.pumpAndSettle();

    // Open adjust dialog for KURTI-S (stock is 2)
    await tester.tap(find.widgetWithText(OutlinedButton, 'Adjust').first);
    await tester.pumpAndSettle();

    // Tap -5 preset chip (2 + (-5) = -3 => Negative!)
    await tester.tap(find.widgetWithText(ChoiceChip, '-5'));
    await tester.pumpAndSettle();

    // Verify negative warning
    expect(find.text('Projected Stock: 2 → -3'), findsOneWidget);
    expect(find.textContaining('Negative stock adjustment requires Manager PIN'), findsOneWidget);

    // Tap Apply
    await tester.tap(find.widgetWithText(FilledButton, 'Apply'));
    await tester.pumpAndSettle();

    // Manager PIN dialog should open
    expect(find.text('Manager Authorization'), findsOneWidget);

    // Enter PIN
    final pinField = find.widgetWithText(TextField, 'Manager PIN (4–6 digits)');
    await tester.enterText(pinField, '1234');
    await tester.pumpAndSettle();

    // Authorize
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(pinVerifyCalled, isTrue);
    expect(adjustCalled, isTrue);
  });

  testWidgets('StockScreen pages through the catalog via meta.total (cs-08)', (WidgetTester tester) async {
    final page2 = [
      {
        'id': 'prod-2',
        'name': 'Lawn Suit',
        'brand': 'Gul Ahmed',
        'taxClass': 'std',
        'status': 'active',
        'variants': [
          {
            'id': 'var-3',
            'sku': 'LAWN-S',
            'pricePaisa': 250000,
            'stock': 8,
            'lowStockThreshold': 5,
            'size': 'S',
            'color': 'Green',
          },
        ],
      },
    ];
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        final page = request.url.queryParameters['page'] ?? '1';
        return http.Response(
          jsonEncode({
            'data': page == '1' ? mockProducts : page2,
            'meta': {'page': int.parse(page), 'page_size': 20, 'total': 21},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });
    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Page 1 (21 products)'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Lawn Suit'), findsOneWidget);
    expect(find.text('Page 2 (21 products)'), findsOneWidget);
  });

  final statusProducts = [
    ...mockProducts,
    {
      'id': 'prod-2',
      'name': 'Draft Shirt',
      'brand': null,
      'taxClass': 'std',
      'status': 'draft',
      'variants': [
        {
          'id': 'var-3',
          'sku': 'SHIRT-D',
          'pricePaisa': 90000,
          'stock': 4,
          'lowStockThreshold': 0,
          'size': 'M',
          'color': 'Red',
        },
      ],
    },
  ];

  testWidgets('StockScreen renders Draft badge only on non-active products (cs-13)', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': statusProducts, 'total': 2}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });
    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();
    // cs-13 review fix: the status ChoiceChips also render 'Draft'/'Active'
    // labels, so scope the badge assertions to the product cards.
    expect(
      find.descendant(of: find.byType(Card), matching: find.text('Draft')),
      findsOneWidget, // badge on 'Draft Shirt'
    );
    expect(
      find.descendant(of: find.byType(Card), matching: find.text('Active')),
      findsNothing, // no badge on the active product
    );
    expect(find.text('Draft Shirt'), findsOneWidget);
  });

  testWidgets('StockScreen status filter sends status param and filters list (cs-13)', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        // cs-13 review fix: the initial load has no status param — only
        // assert/filter once the chip tap actually sends one.
        final hasStatus = request.url.queryParameters.containsKey('status');
        if (hasStatus) {
          expect(request.url.queryParameters['status'], 'draft');
        }
        return http.Response(
          jsonEncode({
            'data': hasStatus
                ? statusProducts.where((p) => p['status'] == 'draft').toList()
                : statusProducts,
            'total': hasStatus ? 1 : 2,
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });
    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, 'Draft'));
    await tester.pumpAndSettle();
    expect(find.text('Draft Shirt'), findsOneWidget);
    expect(find.text('Cotton Kurti'), findsNothing);
  });

  testWidgets('mob-22: the Adjust button is at least 48dp tall', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': mockProducts, 'total': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });
    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();
    // Two variants → two Adjust buttons; both must hit the 48dp target.
    final adjustBtns = find.widgetWithText(OutlinedButton, 'Adjust');
    expect(adjustBtns, findsNWidgets(2));
    for (final btn in adjustBtns.evaluate()) {
      expect(tester.getSize(find.byWidget(btn.widget)).height, greaterThanOrEqualTo(48));
    }
  });

  testWidgets('mob-18: network error with a NON-EMPTY cache renders the offline banner and the cached list',
      (WidgetTester tester) async {
    // Seed the cache (SharedPreferences mock), then fail every network call.
    await api.cacheCatalog([
      Product.fromJson({
        'id': 'cached-1',
        'name': 'Cached Kurta',
        'taxClass': 'std',
        'status': 'active',
        'variants': [
          {
            'id': 'cv-1',
            'sku': 'CACHED-1',
            'pricePaisa': 120000,
            'stock': 4,
            'lowStockThreshold': 2,
          },
        ],
      }),
    ]);
    api.client = MockClient((request) async {
      return http.Response('{"error":"down"}', 500);
    });

    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();

    expect(find.text('Cached Kurta'), findsOneWidget);
    expect(find.textContaining('Offline — showing saved catalog'), findsOneWidget);
  });

  testWidgets('mob-18: network error with an EMPTY cache keeps the error UI + Retry reachable',
      (WidgetTester tester) async {
    api.client = MockClient((request) async {
      return http.Response('{"error":"down"}', 500);
    });

    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();

    expect(find.byIcon(Icons.error_outline), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);
    expect(find.textContaining('Offline — showing saved catalog'), findsNothing);
  });

  test('mob-18: cachedCatalogSavedAt round-trips the cache timestamp', () async {
    SharedPreferences.setMockInitialValues({});
    expect(await api.cachedCatalogSavedAt(), isNull);
    await api.cacheCatalog([]);
    final savedAt = await api.cachedCatalogSavedAt();
    expect(savedAt, isNotNull);
    final diff = DateTime.now().difference(savedAt!);
    expect(diff.inSeconds.abs(), lessThan(5));
  });

  testWidgets('stock adjust sends a stable Idempotency-Key across the PIN retry (AUD-C2-023)',
      (WidgetTester tester) async {
    final idemKeys = <String>[];
    var adjustAttempts = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(
          jsonEncode({'data': mockProducts, 'total': 1}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'manager-token-777'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.contains('/stock/adjust')) {
        adjustAttempts++;
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        if (adjustAttempts == 1) {
          return http.Response(
            jsonEncode({'code': 'PIN_REQUIRED', 'message': 'Manager elevation required'}),
            403,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({'success': true}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const StockScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Adjust').first);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, '+5'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Apply'));
    await tester.pumpAndSettle();

    // First attempt rejected with PIN_REQUIRED → elevation prompt.
    expect(find.text('Manager Authorization'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(adjustAttempts, 2);
    expect(idemKeys, hasLength(2));
    expect(idemKeys[0], isNotEmpty);
    expect(idemKeys[0].length, 36); // uuid v4
    expect(idemKeys[0], idemKeys[1]); // retry reused the same key
  });
}
