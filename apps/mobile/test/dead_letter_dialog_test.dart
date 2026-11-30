import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/l10n/app_localizations.dart';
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

    // Verify diagnostics — mob-21: the conflict type is localized instead of
    // the raw enum name.
    expect(find.text('Dead-Letter Conflict (1)'), findsOneWidget);
    expect(find.text('Conflict: Stock insufficient'), findsOneWidget);
    expect(find.text('STOCKINSUFFICIENT'), findsNothing);
    expect(find.text('Cash: Rs 4,000.00'), findsOneWidget);
    expect(find.text('2x Cotton Kurta (KUR-CONFLICT)'), findsOneWidget);

    // Verify 3 resolution actions — mob-22: each is at least 48dp tall.
    expect(find.text('Reconcile Stock & Sync (Recommended)'), findsOneWidget);
    expect(find.text('Modify Items'), findsOneWidget);
    expect(find.text('Discard Sale'), findsOneWidget);
    final reconcile = find.widgetWithText(FilledButton, 'Reconcile Stock & Sync (Recommended)');
    final modify = find.widgetWithText(OutlinedButton, 'Modify Items');
    final discard = find.widgetWithText(OutlinedButton, 'Discard Sale');
    expect(tester.getSize(reconcile).height, greaterThanOrEqualTo(48));
    expect(tester.getSize(modify).height, greaterThanOrEqualTo(48));
    expect(tester.getSize(discard).height, greaterThanOrEqualTo(48));
  });



  testWidgets('DeadLetterResolutionDialog Reconcile Stock workflow prompts Manager PIN', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-reconcile-1',
      items: [
        {
          'productId': 'prod-10',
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
        // mob-02: the adjust route must receive the REAL product id, not the
        // variant id (the old code passed variantId as productId and 404'd).
        expect(
          request.url.path,
          contains('/products/prod-10/variants/var-10/stock/adjust'),
        );
        return http.Response(
          jsonEncode({'success': true, 'new_stock': 3}),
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
    expect(find.textContaining('Cash Recorded: Rs 3,000.00'), findsOneWidget);

    // Confirm discard
    await tester.tap(find.text('Confirm Discard'));
    await tester.pumpAndSettle();

    // Verify sale is removed from store
    expect(pendingSales.items.isEmpty, isTrue);
  });

  testWidgets('Reconcile reports failure when a stock adjustment fails', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-fail-1',
      items: [
        {
          'productId': 'prod-11',
          'variantId': 'var-11',
          'sku': 'KUR-11',
          'name': 'Failing Kurta',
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
    sale.lastError = 'ApiException(409): Not enough stock for KUR-11';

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
          jsonEncode({'code': 'STOCK_ADJUST_FAILED', 'message': 'boom'}),
          500,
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

    await tester.tap(find.text('Reconcile Stock & Sync (Recommended)'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    // No false success: the adjustment failed, so the failure snackbar shows
    // and the sale is NOT retried/synced.
    expect(find.textContaining('Stock adjustment failed for: KUR-11'), findsOneWidget);
    expect(pendingSales.items.first.status, 'failed');
  });

  testWidgets('Legacy queued sale without productId resolves it from the cached catalog', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-legacy-1',
      items: [
        {
          'variantId': 'var-20',
          'sku': 'KUR-20',
          'name': 'Legacy Kurta',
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
    sale.lastError = 'ApiException(409): Not enough stock for KUR-20';

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'rec-token-123'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'GET' && request.url.path.endsWith('/products')) {
        // Live catalog search returns the parent product carrying the variant.
        return http.Response(
          jsonEncode({
            'data': [
              {
                'id': 'prod-20',
                'name': 'Legacy Kurta',
                'taxClass': 'zero',
                'status': 'active',
                'variants': [
                  {'id': 'var-20', 'sku': 'KUR-20', 'pricePaisa': 150000, 'stock': 0},
                ],
              },
            ],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.contains('/stock/adjust')) {
        expect(request.url.path, contains('/products/prod-20/variants/var-20/stock/adjust'));
        return http.Response(
          jsonEncode({'success': true, 'new_stock': 1}),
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

    await tester.tap(find.text('Reconcile Stock & Sync (Recommended)'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(find.textContaining('Inventory reconciled'), findsOneWidget);
  });
  testWidgets('mob-21: Urdu localizes the conflict label (no raw enum name)', (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-ur-1',
      items: [
        {
          'variantId': 'var-1',
          'sku': 'KUR-UR',
          'name': 'Cotton Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-UR';

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('ur'),
        supportedLocales: const [Locale('en'), Locale('ur')],
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        home: const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    final l10n = AppLocalizations.of(tester.element(find.byType(DeadLetterResolutionDialog)))!;
    expect(find.text(l10n.conflictLabel(l10n.conflictStockInsufficient)), findsOneWidget);
    expect(find.text('STOCKINSUFFICIENT'), findsNothing);
  });

  testWidgets('Modify Items cannot increment the total above cash collected (AUD-C1-030)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-cap-1',
      items: [
        {
          'variantId': 'var-cap',
          'sku': 'KUR-CAP',
          'name': 'Capped Kurta',
          'qty': 1,
          'unitPricePaisa': 200000,
        },
      ],
      // Rs 4,000 collected; one unit is Rs 2,000.
      payments: [
        {'method': 'cash', 'amountPaisa': 400000},
      ],
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-CAP';

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Modify Items'));
    await tester.pumpAndSettle();
    expect(find.text('Modify Items for Sale'), findsOneWidget);

    final addBtn = find.ancestor(
      of: find.byIcon(Icons.add_circle_outline),
      matching: find.byType(IconButton),
    );
    await tester.ensureVisible(addBtn);
    // Rs 2,000 (current) + Rs 2,000 reaches exactly the Rs 4,000 paid → allowed.
    expect(tester.widget<IconButton>(addBtn).onPressed, isNotNull);
    await tester.tap(addBtn);
    await tester.pumpAndSettle();

    // Original Paid + New Total both read Rs 4,000.00 and the add button is
    // now disabled: another unit would record more cash than was collected.
    expect(find.text('Rs 4,000.00'), findsNWidgets(2));
    expect(tester.widget<IconButton>(addBtn).onPressed, isNull);
    await tester.tap(addBtn);
    await tester.pumpAndSettle();
    expect(find.text('Rs 4,000.00'), findsNWidgets(2));

    // Saving at exactly the collected amount stays allowed.
    final save = find.widgetWithText(FilledButton, 'Save & Resync');
    expect(tester.widget<FilledButton>(save).onPressed, isNotNull);
  });

  testWidgets('Modify Items bases refund and increment cap on NET cash (AUD-C2-020)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-net-1',
      items: [
        {
          'variantId': 'var-net',
          'sku': 'KUR-NET',
          'name': 'Net Kurta',
          'qty': 2,
          'unitPricePaisa': 75000,
        },
      ],
      // Tendered Rs 2,000 but net Rs 1,500 (Rs 500 change was handed back).
      payments: [
        {'method': 'cash', 'amountPaisa': 200000},
      ],
      netPaidPaisa: 150000,
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-NET';

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Modify Items'));
    await tester.pumpAndSettle();
    expect(find.text('Modify Items for Sale'), findsOneWidget);

    // Two units at Rs 750 already equal the net Rs 1,500 → add is disabled.
    final addBtn = find.ancestor(
      of: find.byIcon(Icons.add_circle_outline),
      matching: find.byType(IconButton),
    );
    expect(tester.widget<IconButton>(addBtn).onPressed, isNull);
    // 'Original Paid' shows the NET kept (Rs 1,500), never the tendered 2,000.
    expect(find.text('Rs 2,000.00'), findsNothing);

    // Reduce to one unit: refund must be net - computed = Rs 1,500 - 750 = 750.
    await tester.tap(find.byIcon(Icons.remove_circle_outline));
    await tester.pumpAndSettle();
    // Scope money assertions to the TOPMOST dialog: the dead-letter list
    // dialog behind it is also an AlertDialog and renders the same total.
    Finder inDialog(String text) =>
        find.descendant(of: find.byType(AlertDialog).last, matching: find.text(text));
    expect(inDialog('Rs 1,500.00'), findsOneWidget); // Original Paid
    expect(inDialog('Rs 750.00'), findsOneWidget); // New Total
    expect(inDialog('Refund Rs 750.00 cash to customer.'), findsOneWidget);
    expect(inDialog('Refund Rs 1,250.00 cash to customer.'), findsNothing);

    // Cap stops at net: adding the unit back reaches exactly Rs 1,500 → allowed,
    // then disabled; a further unit would exceed the net kept.
    expect(tester.widget<IconButton>(addBtn).onPressed, isNotNull);
    await tester.tap(addBtn);
    await tester.pumpAndSettle();
    expect(tester.widget<IconButton>(addBtn).onPressed, isNull);
    expect(inDialog('Rs 1,500.00'), findsNWidgets(2)); // Original Paid + New Total
    expect(inDialog('Rs 2,000.00'), findsNothing);
  });

  testWidgets('Modify Items prices the edit via POST /pos/quote and records the quoted total (AUD-C2-021)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-quote-1',
      items: [
        {
          'variantId': 'var-q',
          'sku': 'KUR-Q',
          'name': 'Quoted Kurta',
          'qty': 2,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      netPaidPaisa: 150000,
      discount: {'type': 'percent', 'value': 10},
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-Q';

    var quoteCalled = false;
    Map<String, dynamic>? quoteBody;
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) {
        quoteCalled = true;
        quoteBody = jsonDecode(request.body) as Map<String, dynamic>;
        // Server re-prices at CURRENT price + tax: Rs 1,200 total.
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 10000,
            'taxPaisa': 30000,
            'totalPaisa': 120000,
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path.contains('/pos/checkout/idempotency/')) {
        return http.Response(
          jsonEncode({'status': 'not_found'}),
          404,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path.endsWith('/pos/checkout')) {
        // Keep the sale in the queue so the recorded payment can be inspected.
        return http.Response(
          jsonEncode({'code': 'INVALID_PAYMENT', 'message': 'rejected'}),
          400,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Modify Items'));
    await tester.pumpAndSettle();

    // Reduce to one unit then save.
    await tester.tap(find.byIcon(Icons.remove_circle_outline));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    expect(quoteCalled, isTrue);
    expect(quoteBody!['items'], [
      {'variantId': 'var-q', 'qty': 1},
    ]);
    expect(quoteBody!['discount'], {'type': 'percent', 'value': 10});

    // Payment + net are recorded against the QUOTED total (Rs 1,200), not the
    // stale queue-time unit price (Rs 1,000).
    final updated = pendingSales.items.firstWhere((s) => s.id == 'conflict-quote-1');
    expect(updated.payments.first['amountPaisa'], 120000);
    expect(updated.netPaidPaisa, 120000);
  });

  testWidgets('Modify Items rejects a save whose quoted total exceeds cash collected (AUD-C2-021)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-quote-2',
      items: [
        {
          'variantId': 'var-q2',
          'sku': 'KUR-Q2',
          'name': 'Quoted Kurta 2',
          'qty': 1,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
      netPaidPaisa: 100000,
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-Q2';

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/pos/quote')) {
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 0,
            'taxPaisa': 20000,
            'totalPaisa': 120000,
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Modify Items'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    expect(
      find.text(
          'The new total exceeds the cash collected. Collect the additional cash before saving.'),
      findsOneWidget,
    );
    // Dialog stays open and the queued sale is untouched.
    expect(find.text('Modify Items for Sale'), findsOneWidget);
    final unchanged = pendingSales.items.firstWhere((s) => s.id == 'conflict-quote-2');
    expect(unchanged.payments.first['amountPaisa'], 100000);
    expect(unchanged.netPaidPaisa, 100000);
  });

}
