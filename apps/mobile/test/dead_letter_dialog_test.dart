import 'dart:async';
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
    // SYS5-MOB-006: the PIN dialog pre-fills the signed-in user's phone.
    api.userPhone = '03001234567';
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
    // AUD-C4-022: re-elevation is offered only for a PIN_REQUIRED conflict.
    expect(find.text('Re-verify PIN'), findsNothing);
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

  testWidgets('Modify Items banner and New Total are discount-aware (AUD-C3-020)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-discount-1',
      items: [
        {
          'variantId': 'var-d',
          'sku': 'KUR-D',
          'name': 'Discounted Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
          'taxClass': 'zero',
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
      netPaidPaisa: 100000,
      discount: {'type': 'percent', 'value': 10},
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-D';

    var quoteCalls = 0;
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) {
        quoteCalls++;
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 10000,
            'taxPaisa': 0,
            'totalPaisa': 90000,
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

    // Gross queue-time total was Rs 1,000 and the old banner showed no refund.
    // Mirroring pos_screen._total: 1,000 - 10% = 900, so the cashier must hand
    // back 100 and the New Total is the discounted 900.
    expect(find.text('Rs 900.00'), findsOneWidget);
    expect(find.text('Refund Rs 100.00 cash to customer.'), findsOneWidget);

    // A discounted tax-exempt sale no longer blocks Save at open.
    final save = find.widgetWithText(FilledButton, 'Save & Resync');
    expect(tester.widget<FilledButton>(save).onPressed, isNotNull);

    await tester.tap(save);
    await tester.pumpAndSettle();

    expect(quoteCalls, 1);
    final updated =
        pendingSales.items.firstWhere((s) => s.id == 'conflict-discount-1');
    expect(updated.payments.first['amountPaisa'], 90000);
    expect(updated.netPaidPaisa, 90000);
  });

  testWidgets('Modify Items estimate includes tenant tax at the std rate (AUD-C3-020)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-tax-1',
      items: [
        {
          'variantId': 'var-tax',
          'sku': 'KUR-TAX',
          'name': 'Taxed Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
          'taxClass': 'std',
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 120000},
      ],
      netPaidPaisa: 120000,
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-TAX';

    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) {
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 0,
            'taxPaisa': 17000,
            'totalPaisa': 117000,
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

    // Tenants' default std rate is 17%: 1,000 + 170 = the 1,170 New Total the
    // server will require, with 30 due back from the 1,200 collected.
    expect(find.text('Rs 1,170.00'), findsOneWidget);
    expect(find.text('Refund Rs 30.00 cash to customer.'), findsOneWidget);
    expect(
      tester
          .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Save & Resync'))
          .onPressed,
      isNotNull,
    );

    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    final updated =
        pendingSales.items.firstWhere((s) => s.id == 'conflict-tax-1');
    expect(updated.payments.first['amountPaisa'], 117000);
    expect(updated.netPaidPaisa, 117000);
  });

  testWidgets(
      'Modify Items recomputes from the quote and records a confirmed cash difference (AUD-C3-020/021)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-diff-1',
      items: [
        {
          'variantId': 'var-diff',
          'sku': 'KUR-DIFF',
          'name': 'Drifted Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
          'taxClass': 'zero',
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
      netPaidPaisa: 100000,
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-DIFF';

    var quoteCalls = 0;
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) {
        quoteCalls++;
        // Current price drift: the quote exceeds the stale estimate AND the
        // cash already collected.
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 120000,
            'discountPaisa': 0,
            'taxPaisa': 0,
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
    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    // The collect-additional-cash guard now offers a confirmed continuation
    // instead of dead-ending.
    expect(
      find.text(
          'The new total exceeds the cash collected. Collect the additional cash before saving.'),
      findsOneWidget,
    );
    expect(
      find.widgetWithText(FilledButton, 'Customer paid the difference'),
      findsOneWidget,
    );
    // New Total was recomputed from the quote (not the stale Rs 1,000 estimate).
    expect(find.text('Rs 1,200.00'), findsOneWidget);

    await tester
        .tap(find.widgetWithText(FilledButton, 'Customer paid the difference'));
    await tester.pumpAndSettle();

    expect(quoteCalls, 1);
    final updated =
        pendingSales.items.firstWhere((s) => s.id == 'conflict-diff-1');
    expect(updated.payments.first['amountPaisa'], 120000);
    expect(updated.netPaidPaisa, 120000);
    expect(find.text('Sale items modified and re-queued for sync.'),
        findsOneWidget);
  });

  testWidgets('Reconcile sends a stable per-(sale,variant) key and skips committed SKUs (AUD-C3-022)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-reconcile-2',
      items: [
        {
          'productId': 'prod-a',
          'variantId': 'var-a',
          'sku': 'KUR-A',
          'name': 'Kurta A',
          'qty': 1,
          'unitPricePaisa': 100000,
        },
        {
          'productId': 'prod-b',
          'variantId': 'var-b',
          'sku': 'KUR-B',
          'name': 'Kurta B',
          'qty': 1,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 200000},
      ],
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    // No SKU in the message → no conflictingSku → both items are targets.
    sale.lastError = 'ApiException(409): STOCK_INSUFFICIENT';

    final adjustVariants = <String>[];
    final idemKeys = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'rec-token-2'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path.contains('/stock/adjust')) {
        final segments = request.url.pathSegments;
        // .../variants/{variantId}/stock/adjust
        final variantId = segments[segments.length - 3];
        adjustVariants.add(variantId);
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        final firstB = variantId == 'var-b' &&
            adjustVariants.where((v) => v == 'var-b').length == 1;
        if (firstB) {
          return http.Response(
            jsonEncode({'code': 'STOCK_ADJUST_FAILED', 'message': 'boom'}),
            500,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({'success': true, 'new_stock': 5}),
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

    Future<void> reconcileOnce() async {
      await tester.tap(find.text('Reconcile Stock & Sync (Recommended)'));
      await tester.pumpAndSettle();
      await tester.enterText(
          find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Authorize'));
      await tester.pumpAndSettle();
    }

    // First tap: var-a commits, var-b fails mid-loop.
    await reconcileOnce();
    expect(adjustVariants, ['var-a', 'var-b']);
    expect(idemKeys, [
      'reconcile:conflict-reconcile-2:var-a',
      'reconcile:conflict-reconcile-2:var-b',
    ]);
    expect(find.textContaining('Stock adjustment failed for: KUR-B'),
        findsOneWidget);

    // Second tap: var-a is skipped (already committed) and var-b retries with
    // the SAME stable key (server-side replay/dedupe).
    await reconcileOnce();
    expect(adjustVariants, ['var-a', 'var-b', 'var-b']);
    expect(idemKeys.last, 'reconcile:conflict-reconcile-2:var-b');
  });

  testWidgets(
      'Modify Items freezes the edit controls while the quote is in flight (AUD-C4-020)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-race-1',
      items: [
        {
          'variantId': 'var-race',
          'sku': 'KUR-RACE',
          'name': 'Race Kurta',
          'qty': 2,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 200000},
      ],
      netPaidPaisa: 200000,
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(409): Not enough stock for KUR-RACE';

    final quoteGate = Completer<http.Response>();
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) return quoteGate.future;
      if (path.contains('/pos/checkout/idempotency/')) {
        return http.Response(
          jsonEncode({'status': 'not_found'}),
          404,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path.endsWith('/pos/checkout')) {
        // Keep the sale in the queue so the recorded payment is inspectable.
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

    // Reduce to one unit so the server quote (Rs 1,200) differs from the
    // queue-time estimate and proves the quote drove the recorded payment.
    await tester.tap(find.byIcon(Icons.remove_circle_outline));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pump(); // quote request is now awaiting quoteGate

    IconButton editButton(IconData icon) => tester.widget<IconButton>(
          find.ancestor(
            of: find.byIcon(icon),
            matching: find.byType(IconButton),
          ),
        );
    // The three item controls are disabled while the POST /pos/quote is in
    // flight, so an edit can no longer land mid-flight and record a payment
    // against a different cart.
    expect(editButton(Icons.remove_circle_outline).onPressed, isNull);
    expect(editButton(Icons.add_circle_outline).onPressed, isNull);
    expect(editButton(Icons.delete_outline).onPressed, isNull);

    quoteGate.complete(http.Response(
      jsonEncode({
        'subtotalPaisa': 100000,
        'discountPaisa': 0,
        'taxPaisa': 20000,
        'totalPaisa': 120000,
      }),
      200,
      headers: {'content-type': 'application/json'},
    ));
    await tester.pumpAndSettle();

    final updated =
        pendingSales.items.firstWhere((s) => s.id == 'conflict-race-1');
    expect(updated.payments.first['amountPaisa'], 120000);
    expect(updated.netPaidPaisa, 120000);
  });

  testWidgets(
      'Modify Items keeps the dialog open and errors when the sale already synced (AUD-C4-021)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-gone-1',
      items: [
        {
          'variantId': 'var-gone',
          'sku': 'KUR-GONE',
          'name': 'Gone Kurta',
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
    sale.lastError = 'ApiException(409): Not enough stock for KUR-GONE';

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/pos/quote')) {
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 0,
            'taxPaisa': 0,
            'totalPaisa': 100000,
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

    // A background sync committed the sale while the dialog was open.
    await pendingSales.discardSale('conflict-gone-1');

    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    // No false success: the dialog stays open with the finding's error.
    expect(
      find.text(
          'This sale has already synced — review it on the server before refunding.'),
      findsOneWidget,
    );
    expect(find.text('Sale items modified and re-queued for sync.'),
        findsNothing);
    expect(find.text('Modify Items for Sale'), findsOneWidget);
  });

  testWidgets(
      'Discard Sale errors instead of reporting success when the sale already synced (AUD-C4-021)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-gone-2',
      items: [
        {
          'variantId': 'var-gone2',
          'sku': 'KUR-GONE2',
          'name': 'Gone Kurta 2',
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
    sale.lastError = 'ApiException(409): STOCK_INSUFFICIENT';

    await tester.pumpWidget(
      localizedApp(
        const Scaffold(body: DeadLetterResolutionDialog()),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Discard Sale'));
    await tester.pumpAndSettle();

    // The sale left the queue while the discard confirmation was open.
    await pendingSales.discardSale('conflict-gone-2');

    await tester.tap(find.text('Confirm Discard'));
    await tester.pumpAndSettle();

    expect(
      find.text(
          'This sale has already synced — review it on the server before refunding.'),
      findsOneWidget,
    );
    expect(find.textContaining('Offline sale discarded'), findsNothing);
  });

  testWidgets(
      'PIN_REQUIRED conflict offers Re-verify PIN and retries with a fresh token (AUD-C4-022)',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-pin-1',
      items: [
        {
          'variantId': 'var-pin',
          'sku': 'KUR-PIN',
          'name': 'Pin Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
      netPaidPaisa: 100000,
      discount: {'type': 'percent', 'value': 20},
      elevationToken: 'burned-token',
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'PIN_REQUIRED: Staff PIN required';

    String? checkoutToken;
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'fresh-token'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(
          jsonEncode({'status': 'not_found'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        for (final entry in request.headers.entries) {
          if (entry.key.toLowerCase() == 'x-elevation-token') {
            checkoutToken = entry.value;
          }
        }
        return http.Response(
          jsonEncode({
            'order': {'id': 'o-1', 'number': 'ORD-1', 'totalPaisa': 100000},
            'invoice': {'id': 'i-1', 'number': 'INV-1', 'totalPaisa': 100000},
            'change_due_paisa': 0,
          }),
          201,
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

    expect(find.text('Re-verify PIN'), findsOneWidget);
    await tester.tap(find.text('Re-verify PIN'));
    await tester.pumpAndSettle();
    expect(find.text('Re-verify Manager PIN'), findsOneWidget);

    await tester.enterText(
        find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.pumpAndSettle();
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    // The sync retried with the FRESH token, not the consumed one, and the
    // sale is gone from the queue.
    expect(checkoutToken, 'fresh-token');
    expect(pendingSales.items.any((s) => s.id == 'conflict-pin-1'), isFalse);
    expect(find.text('PIN re-verified. Sale synced successfully.'),
        findsOneWidget);
  });

  testWidgets('SYS4-MOB-001: Modify Items corrects a stranded customer phone',
      (WidgetTester tester) async {
    await pendingSales.enqueue(
      id: 'conflict-phone-1',
      items: [
        {
          'variantId': 'var-p',
          'sku': 'KUR-P',
          'name': 'Phone Kurta',
          'qty': 1,
          'unitPricePaisa': 100000,
          'taxClass': 'zero',
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 100000},
      ],
      netPaidPaisa: 100000,
      customerPhone: '0345', // would 400 on replay (too short for PHONE_PATTERN)
    );
    final sale = pendingSales.items.first;
    sale.status = 'failed';
    sale.lastError = 'ApiException(400): phone must be 10-15 digits';

    api.client = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/pos/quote')) {
        return http.Response(
          jsonEncode({
            'subtotalPaisa': 100000,
            'discountPaisa': 0,
            'taxPaisa': 0,
            'totalPaisa': 100000,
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
        return http.Response(
          jsonEncode({'code': 'INVALID_PAYMENT', 'message': 'rejected'}),
          400,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    await tester.pumpWidget(
      localizedApp(const Scaffold(body: DeadLetterResolutionDialog())),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(OutlinedButton, 'Modify Items'));
    await tester.pumpAndSettle();

    // The phone field is prefilled with the stranded value.
    final phoneField = find.widgetWithText(TextField, 'Customer phone (optional)');
    expect(phoneField, findsOneWidget);
    expect(find.text('0345'), findsOneWidget);

    // Correct it to a valid phone and save; the corrected phone is persisted.
    await tester.enterText(phoneField, '03001234567');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Save & Resync'));
    await tester.pumpAndSettle();

    final updated =
        pendingSales.items.firstWhere((s) => s.id == 'conflict-phone-1');
    expect(updated.customerPhone, '03001234567');
  });

}
