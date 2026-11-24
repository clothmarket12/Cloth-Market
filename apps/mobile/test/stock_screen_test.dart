import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/screens/stock_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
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
      const MaterialApp(
        home: StockScreen(),
      ),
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
      const MaterialApp(
        home: StockScreen(),
      ),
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
      const MaterialApp(
        home: StockScreen(),
      ),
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
}
