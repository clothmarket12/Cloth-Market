import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/widgets/dead_letter_dialog.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.clear();
  });

  testWidgets('DeadLetterResolutionDialog displays conflict diagnostics and cash collected', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-sale-99',
      items: [
        {
          'variantId': 'var-99',
          'sku': 'KUR-CONFLICT',
          'name': 'Cotton Kurta',
          'qty': 2,
          'unitPricePaisa': 200000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 400000},
      ],
    );

    // Mark sale as failed with 409 STOCK_INSUFFICIENT
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-CONFLICT';

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(
          body: DeadLetterResolutionDialog(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Verify diagnostics
    expect(find.text('Dead-Letter Conflict (1)'), findsOneWidget);
    expect(find.text('Conflict: STOCKINSUFFICIENT'), findsOneWidget);
    expect(find.text('Cash: Rs 4000.00'), findsOneWidget);
    expect(find.text('2x Cotton Kurta (KUR-CONFLICT)'), findsOneWidget);

    // Verify 3 resolution actions
    expect(find.text('Reconcile Stock & Sync (Recommended)'), findsOneWidget);
    expect(find.text('Modify Items'), findsOneWidget);
    expect(find.text('Discard Sale'), findsOneWidget);
  });

  testWidgets('DeadLetterResolutionDialog Reconcile Stock workflow prompts Manager PIN', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-reconcile-1',
      items: [
        {
          'variantId': 'var-10',
          'sku': 'KUR-10',
          'name': 'Lawn Kurta',
          'qty': 1,
          'unitPricePaisa': 150000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-10';

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'rec-token-123'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.contains('/stock/adjust')) {
        return http.Response(
          jsonEncode({'success': true}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(
          body: DeadLetterResolutionDialog(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Tap Reconcile Stock & Sync
    await tester.tap(find.text('Reconcile Stock & Sync (Recommended)'));
    await tester.pumpAndSettle();

    // Verify Manager PIN dialog opened
    expect(find.text('Physical Inventory Reconciliation'), findsOneWidget);

    // Enter PIN
    final pinField = find.widgetWithText(TextField, 'Manager PIN (4–6 digits)');
    await tester.enterText(pinField, '1234');
    await tester.pumpAndSettle();

    // Authorize
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    // Verify SnackBar notice appears
    expect(find.textContaining('Inventory reconciled'), findsOneWidget);
  });

  testWidgets('DeadLetterResolutionDialog Discard Sale shows safety warning and removes sale', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-discard-1',
      items: [
        {
          'variantId': 'var-discard',
          'sku': 'DISC-01',
          'name': 'Discarded Item',
          'qty': 1,
          'unitPricePaisa': 300000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 300000},
      ],
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): STOCK_INSUFFICIENT';

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(
          body: DeadLetterResolutionDialog(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Tap Discard Sale
    await tester.tap(find.text('Discard Sale'));
    await tester.pumpAndSettle();

    // Verify safety warning with cash amount
    expect(find.text('Audited Discard'), findsOneWidget);
    expect(find.textContaining('Cash Recorded: Rs 3000.00'), findsOneWidget);

    // Confirm discard
    await tester.tap(find.text('Confirm Discard'));
    await tester.pumpAndSettle();

    // Verify sale is removed from store
    expect(pendingSales.items.isEmpty, isTrue);
  });
}
