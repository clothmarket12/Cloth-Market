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
}
