import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/home_shell.dart';

import 'localized_app.dart';

// PERF-014: every request touching a /pos/ path during a widget test lands
// here, so the empty-queue test can assert zero sync traffic.
final List<String> posRequestLog = <String>[];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.clear();
    await pendingSales.load();
    posRequestLog.clear();
    // PERF-014 review fix (CRITICAL): HomeShell subscribes to the
    // connectivity stream in initState; without this mock the EventChannel's
    // 'listen' call reports a MissingPluginException asynchronously and
    // FAILS every widget test that pumps HomeShell. 'check' answers the
    // checkConnectivity() probe with wifi.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/connectivity'),
      (call) async => call.method == 'check' ? <String>['wifi'] : null,
    );

    api.client = MockClient((request) async {
      if (request.url.path.contains('/pos/')) {
        posRequestLog.add(request.method + ' ' + request.url.path);
      }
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
            'salesPaisa': 1000000,
            'orders': 5,
            'avgOrderPaisa': 200000,
            'lowStockCount': 1,
            'refundsPaisa': 50000,
            'paymentMix': {'cash': 1000000},
            'lowStockItems': [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/connectivity'),
      null,
    );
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

  testWidgets('HomeShell makes no sync requests while the queue is empty', (WidgetTester tester) async {
    await tester.pumpWidget(
      localizedApp(const HomeShell()),
    );
    await tester.pumpAndSettle();
    await tester.pump(const Duration(seconds:45)); // > 2 old poll ticks
    // Only the sync endpoints count — the POS tab itself legitimately loads
    // /pos/tax-classes on mount.
    bool isSyncPath(String e) =>
        e.contains('/pos/checkout') || e.contains('/pos/carts') || e.contains('/pos/quote');
    expect(posRequestLog.where(isSyncPath), isEmpty);
  });
}
