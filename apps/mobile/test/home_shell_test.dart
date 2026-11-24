import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/home_shell.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.load();

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/products')) {
        return http.Response(jsonEncode({'data': [], 'total': 0}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/orders')) {
        return http.Response(jsonEncode({'data': []}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/returns')) {
        return http.Response(jsonEncode({'data': []}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/dashboard/kpis')) {
        return http.Response(
          jsonEncode({
            'sales_paisa': 1000000,
            'orders': 5,
            'avg_order_paisa': 200000,
            'low_stock_count': 1,
            'refunds_paisa': 50000,
            'payment_mix': {'cash': 1000000},
            'low_stock_items': [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
  });

  testWidgets('HomeShell renders 5 navigation destinations and navigates smoothly', (WidgetTester tester) async {
    await tester.pumpWidget(
      localizedApp(const HomeShell()),
    );
    await tester.pumpAndSettle();

    // Verify 5 NavigationBar destinations
    expect(find.byType(NavigationBar), findsOneWidget);
    expect(find.text('POS'), findsOneWidget);
    expect(find.text('Inventory'), findsOneWidget);
    expect(find.text('Orders'), findsOneWidget);
    expect(find.text('Returns'), findsOneWidget);
    expect(find.text('Today'), findsOneWidget);

    // Initial screen is POS
    expect(find.text('Scan & Sell'), findsOneWidget);

    // Navigate to Inventory tab (index 1)
    await tester.tap(find.text('Inventory'));
    await tester.pumpAndSettle();
    expect(find.text('Inventory & Stock'), findsOneWidget);

    // Navigate to Returns tab (index 3)
    await tester.tap(find.text('Returns'));
    await tester.pumpAndSettle();
    expect(find.text('Return Requests'), findsOneWidget);

    // Navigate to Today tab (index 4)
    await tester.tap(find.widgetWithText(NavigationDestination, 'Today'));
    await tester.pumpAndSettle();
    expect(find.text('Sales today'), findsOneWidget);

    // Tap Low stock card -> routes to Inventory (tab 1)
    await tester.tap(find.text('Low stock'));
    await tester.pumpAndSettle();
    expect(find.text('Inventory & Stock'), findsOneWidget);

    // Return to Today tab
    await tester.tap(find.widgetWithText(NavigationDestination, 'Today'));
    await tester.pumpAndSettle();

    // Scroll until Refunds card is visible, then tap -> routes to Returns (tab 3)
    await tester.ensureVisible(find.text('Refunds'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Refunds'));
    await tester.pumpAndSettle();
    expect(find.text('Return Requests'), findsOneWidget);
  });
}
