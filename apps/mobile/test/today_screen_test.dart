// SYS-UX-006: Today's failed fetch must render the shared scrollable
// error + Retry state (not a bare raw-exception Center), and Retry must
// recover in place.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/screens/today_screen.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('SYS-UX-006: a failed Today fetch shows a scrollable error with Retry that recovers',
      (WidgetTester tester) async {
    var calls = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/dashboard/kpis')) {
        calls += 1;
        if (calls == 1) {
          return http.Response('{"message":"down"}', 500,
              headers: {'content-type': 'application/json'});
        }
        return http.Response(
          jsonEncode({
            'salesPaisa': 1000000,
            'orders': 5,
            'avgOrderPaisa': 200000,
            'lowStockCount': 0,
            'refundsPaisa': 0,
            'paymentMix': {'cash': 1000000},
            'lowStockItems': [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(localizedApp(const TodayScreen()));
    await tester.pumpAndSettle();

    expect(find.byIcon(Icons.error_outline), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);
    expect(find.byType(ListView), findsWidgets);

    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();

    expect(find.text('Sales today'), findsOneWidget);
    expect(find.text('Retry'), findsNothing);
  });

  testWidgets('SYS-PERF-007: tab re-activation within the freshness window does not refetch',
      (WidgetTester tester) async {
    var calls = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/dashboard/kpis')) {
        calls += 1;
        return http.Response(
          jsonEncode({
            'salesPaisa': 1000000,
            'orders': 5,
            'avgOrderPaisa': 200000,
            'lowStockCount': 0,
            'refundsPaisa': 0,
            'paymentMix': {'cash': 1000000},
            'lowStockItems': [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    final signal = ValueNotifier<int>(4);
    await tester.pumpWidget(localizedApp(
      TodayScreen(refreshSignal: signal, tabIndex: 4),
    ));
    await tester.pumpAndSettle();
    expect(calls, 1);

    // Leave the tab and come back twice within the 45s window.
    signal.value = 0;
    await tester.pumpAndSettle();
    signal.value = 4;
    await tester.pumpAndSettle();
    signal.value = 0;
    await tester.pumpAndSettle();
    signal.value = 4;
    await tester.pumpAndSettle();

    expect(calls, 1, reason: 'fresh data within tabRefreshWindow is reused');
  });
}
