import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/l10n/app_localizations.dart';
import 'package:clothmarket_mobile/screens/orders_screen.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    // SYS5-MOB-006: the PIN dialog pre-fills the signed-in user's phone.
    api.userPhone = '03001234567';
  });

  Map<String, dynamic> order({
    required String id,
    required String number,
    String status = 'confirmed',
    String source = 'storefront',
    int totalPaisa = 89000,
  }) =>
      {
        'id': id,
        'number': number,
        'status': status,
        'source': source,
        'totalPaisa': totalPaisa,
        'paidPaisa': 0,
        'codFlag': true,
        'createdAt': '2026-11-25T10:00:00Z',
      };

  testWidgets('mob-17: the pagination footer appears once the future resolves (25 orders)',
      (WidgetTester tester) async {
    final orders = List.generate(
      25,
      (i) => order(id: 'o-$i', number: 'ORD-2026-${i.toString().padLeft(5, '0')}'),
    );
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/orders')) {
        return http.Response(
          jsonEncode({'data': orders, 'meta': {'total': 25}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const OrdersScreen()));
    await tester.pumpAndSettle();

    // The footer is a Column sibling of the FutureBuilder — it must render
    // WITHOUT any further interaction (mob-17 regression: _total was assigned
    // inside _load, but the FutureBuilder rebuild never reached the footer).
    expect(find.text('Next'), findsOneWidget);
    expect(find.text('Previous'), findsOneWidget);
  });

  testWidgets('SYS-UX-013: COD dialog prefills the exact total and posts exact paisa',
      (WidgetTester tester) async {
    Map<String, dynamic>? posted;
    api.client = MockClient((request) async {
      if (request.method == 'POST' && request.url.path.endsWith('/cod-delivered')) {
        posted = jsonDecode(request.body) as Map<String, dynamic>;
        return http.Response(jsonEncode({'ok': true}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.url.path.endsWith('/orders')) {
        return http.Response(
          jsonEncode({
            'data': [
              order(
                id: 'o-cod',
                number: 'ORD-2026-00001',
                status: 'shipped',
                totalPaisa: 150050,
              ),
            ],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const OrdersScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Mark Delivered'));
    await tester.pumpAndSettle();

    // Prefill is two-decimal, not the rounded whole rupee (1500 or 1501).
    final field = tester.widget<TextField>(
      find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextField)),
    );
    expect(field.controller?.text, '1500.50');
    expect(find.text('Cash collected (Rs, max 1500.50)'), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Confirm'));
    await tester.pumpAndSettle();
    expect(posted?['cod_amount_paisa'], 150050);
  });

  testWidgets('SYS-UX-006: Orders error state shows the shared Retry and recovers; empty is scrollable',
      (WidgetTester tester) async {
    var calls = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/orders')) {
        calls += 1;
        if (calls == 1) {
          return http.Response('{"message":"down"}', 500,
              headers: {'content-type': 'application/json'});
        }
        return http.Response(
            jsonEncode({'data': [], 'meta': {'total': 0}}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(localizedApp(const OrdersScreen()));
    await tester.pumpAndSettle();

    expect(find.byIcon(Icons.error_outline), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();

    // Empty state is inside a scrollable ListView so pull-to-refresh works.
    expect(find.text('No orders yet'), findsOneWidget);
    expect(find.byType(ListView), findsWidgets);
  });

  testWidgets('SYS-PERF-007: Orders does not refetch on a tab re-activation within the window',
      (WidgetTester tester) async {
    var calls = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/orders')) {
        calls += 1;
        return http.Response(
            jsonEncode({'data': [], 'meta': {'total': 0}}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{}', 200);
    });

    final signal = ValueNotifier<int>(2);
    await tester.pumpWidget(localizedApp(
      OrdersScreen(refreshSignal: signal, tabIndex: 2),
    ));
    await tester.pumpAndSettle();
    expect(calls, 1);

    signal.value = 0;
    await tester.pumpAndSettle();
    signal.value = 2;
    await tester.pumpAndSettle();
    expect(calls, 1);
  });

  testWidgets('mob-21: Urdu renders localized status and source tokens (no raw English)',
      (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/orders')) {
        return http.Response(
          jsonEncode({
            'data': [
              order(id: 'o-1', number: 'ORD-2026-00001', status: 'confirmed', source: 'storefront'),
            ],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('ur'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: const OrdersScreen(),
      ),
    );
    await tester.pumpAndSettle();

    final l10n = AppLocalizations.of(
      tester.element(find.byType(OrdersScreen)),
    )!;
    expect(l10n.statusConfirmed, 'تصدیق شدہ');
    expect(find.textContaining('تصدیق شدہ'), findsOneWidget);
    expect(find.textContaining('آن لائن اسٹور'), findsOneWidget);
    // No raw status token leaked into the row.
    expect(find.textContaining('confirmed'), findsNothing);
    expect(find.textContaining('storefront'), findsNothing);
  });

  testWidgets('SYS3-MOB-001: COD delivered elevates with Manager PIN on PIN_REQUIRED',
      (WidgetTester tester) async {
    var deliverAttempts = 0;
    bool pinVerifyCalled = false;

    api.client = MockClient((request) async {
      if (request.method == 'POST' && request.url.path.endsWith('/cod-delivered')) {
        deliverAttempts++;
        if (deliverAttempts == 1) {
          return http.Response(
            jsonEncode({'code': 'PIN_REQUIRED', 'message': 'Manager elevation required'}),
            403,
            headers: {'content-type': 'application/json'},
          );
        }
        expect(request.headers['x-elevation-token'], 'cod-tok-99');
        return http.Response(jsonEncode({'ok': true}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && request.url.path.endsWith('/auth/pin/verify')) {
        pinVerifyCalled = true;
        return http.Response(
          jsonEncode({'elevation_token': 'cod-tok-99'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/orders')) {
        return http.Response(
          jsonEncode({
            'data': [
              order(id: 'o-cod', number: 'ORD-2026-00001', status: 'shipped'),
            ],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const OrdersScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Mark Delivered'));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, 'Confirm'));
    await tester.pumpAndSettle();

    // First attempt rejected with PIN_REQUIRED → elevation prompt.
    expect(find.text('Manager Authorization'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(pinVerifyCalled, isTrue);
    expect(deliverAttempts, 2);
  });

  testWidgets('SYS3-MOB-002: cancelling an order elevates with Manager PIN on PIN_REQUIRED',
      (WidgetTester tester) async {
    var statusAttempts = 0;
    bool pinVerifyCalled = false;

    api.client = MockClient((request) async {
      if (request.method == 'POST' && request.url.path.endsWith('/status')) {
        statusAttempts++;
        if (statusAttempts == 1) {
          return http.Response(
            jsonEncode({'code': 'PIN_REQUIRED', 'message': 'Manager elevation required'}),
            403,
            headers: {'content-type': 'application/json'},
          );
        }
        expect(request.headers['x-elevation-token'], 'cancel-tok-99');
        return http.Response(jsonEncode({'ok': true}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && request.url.path.endsWith('/auth/pin/verify')) {
        pinVerifyCalled = true;
        return http.Response(
          jsonEncode({'elevation_token': 'cancel-tok-99'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/orders')) {
        return http.Response(
          jsonEncode({
            'data': [
              order(id: 'o-1', number: 'ORD-2026-00001', status: 'pending'),
            ],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const OrdersScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Cancelled'));
    await tester.pumpAndSettle();

    expect(find.text('Manager Authorization'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(pinVerifyCalled, isTrue);
    expect(statusAttempts, 2);
  });
}
