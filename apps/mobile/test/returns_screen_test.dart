import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/screens/returns_screen.dart';

import 'localized_app.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    // SYS5-MOB-006: the PIN dialog pre-fills the signed-in user's phone.
    api.userPhone = '03001234567';
  });

  final mockReturns = [
    {
      'id': 'ret-1',
      'order_id': 'ord-1',
      'order_item_id': 'item-1',
      'customer_phone': '+923001112233',
      'reason': 'Damaged embroidery',
      'requested_qty': 1,
      'status': 'pending',
      'resolution': null,
      'created_at': '2026-11-15T10:00:00Z',
      'order_number': 'ORD-2026-00010',
      'item_name': 'Formal Kameez',
      'sku': 'KAM-01',
    },
    {
      'id': 'ret-2',
      'order_id': 'ord-2',
      'order_item_id': 'item-2',
      'customer_phone': '+923004445566',
      'reason': 'Wrong color',
      'requested_qty': 1,
      'status': 'approved',
      'resolution': 'refund',
      'created_at': '2026-11-15T09:00:00Z',
      'order_number': 'ORD-2026-00011',
      'item_name': 'Printed Lawn',
      'sku': 'LAWN-02',
    },
  ];

  testWidgets('ReturnsScreen renders list, filter chips, and pending actions', (WidgetTester tester) async {
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': mockReturns, 'meta': {'total': 2}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const ReturnsScreen()),
    );

    // Initial load
    await tester.pumpAndSettle();

    // Verify AppBar title and Filter Chips. mob-21: the card badge now shows
    // the same localized label as the filter chip ('Pending'/'Approved'
    // instead of the raw 'PENDING'), so those strings appear TWICE.
    expect(find.text('Return Requests'), findsOneWidget);
    expect(find.text('Pending'), findsNWidgets(2));
    expect(find.text('Approved'), findsNWidgets(2));
    expect(find.text('Rejected'), findsOneWidget);
    expect(find.text('All'), findsOneWidget);
    // The raw uppercase tokens are gone from the badges.
    expect(find.text('PENDING'), findsNothing);
    expect(find.text('APPROVED'), findsNothing);

    // Verify items in list
    expect(find.text('Formal Kameez'), findsOneWidget);
    expect(find.text('SKU: KAM-01'), findsOneWidget);
    expect(find.text('Reason: Damaged embroidery'), findsOneWidget);
    // mob-21: the approved card's resolution line is localized
    // ('Resolution: Refund' — the pending card's action button also says
    // 'Refund', so scope the assertion to the full line).
    expect(find.text('Resolution: Refund'), findsOneWidget);
    // cs-05: created-at renders in PKT (fixture created_at 2026-11-15T10:00:00Z).
    expect(find.text('Created: 15 Nov 2026, 03:00 pm PKT'), findsOneWidget);

    // Verify pending action buttons exist
    expect(find.text('Refund'), findsOneWidget);
    expect(find.text('Restock & Refund'), findsOneWidget);
    expect(find.text('Replace'), findsOneWidget);
    expect(find.text('Reject'), findsOneWidget);
  });

  testWidgets('ReturnsScreen reject flow prompts for note and submits', (WidgetTester tester) async {
    bool rejectCalled = false;
    String? capturedNote;

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [mockReturns.first], 'meta': {'total': 1}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/returns/ret-1/reject')) {
        rejectCalled = true;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        capturedNote = body['note'] as String?;
        return http.Response(
          jsonEncode({'id': 'ret-1', 'status': 'rejected'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const ReturnsScreen()),
    );
    await tester.pumpAndSettle();

    // Tap Reject button
    await tester.tap(find.text('Reject'));
    await tester.pumpAndSettle();

    // Dialog should be open
    expect(find.text('Reject Return Request'), findsOneWidget);

    // Enter note
    await tester.enterText(find.byType(TextField).last, 'Item altered by customer');
    await tester.pumpAndSettle();

    // Confirm reject in dialog
    await tester.tap(find.widgetWithText(FilledButton, 'Reject'));
    await tester.pumpAndSettle();

    expect(rejectCalled, isTrue);
    expect(capturedNote, 'Item altered by customer');
  });

  testWidgets('ReturnsScreen handles 403 PIN_REQUIRED by elevating with Manager PIN', (WidgetTester tester) async {
    int approveAttempts = 0;
    bool pinVerifyCalled = false;

    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [mockReturns.first], 'meta': {'total': 1}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/returns/ret-1/approve')) {
        approveAttempts++;
        if (approveAttempts == 1) {
          // Reject first attempt with PIN_REQUIRED
          return http.Response(
            jsonEncode({'code': 'PIN_REQUIRED', 'message': 'Manager elevation required'}),
            403,
            headers: {'content-type': 'application/json'},
          );
        } else {
          // Verify elevation token was attached
          expect(request.headers['x-elevation-token'], 'elevated-tok-99');
          return http.Response(
            jsonEncode({'id': 'ret-1', 'status': 'approved'}),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
      }
      if (request.url.path.endsWith('/auth/pin/verify')) {
        pinVerifyCalled = true;
        return http.Response(
          jsonEncode({'elevation_token': 'elevated-tok-99'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(
      localizedApp(const ReturnsScreen()),
    );
    await tester.pumpAndSettle();

    // Tap Refund button
    await tester.tap(find.text('Refund'));
    await tester.pumpAndSettle();

    // Manager PIN dialog should appear
    expect(find.text('Manager Authorization'), findsOneWidget);

    // Enter PIN 1234
    final pinField = find.widgetWithText(TextField, 'Manager PIN (4–6 digits)');
    await tester.enterText(pinField, '1234');
    await tester.pumpAndSettle();

    // Tap Authorize
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(pinVerifyCalled, isTrue);
    expect(approveAttempts, 2);
    expect(find.text('Return request approved successfully.'), findsOneWidget);
  });

  testWidgets('POS return sends a stable Idempotency-Key across the PIN retry (AUD-C1-029)',
      (WidgetTester tester) async {
    final idemKeys = <String>[];
    var returnAttempts = 0;
    api.client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [], 'meta': {'total': 0}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && request.url.path.endsWith('/pos/returns')) {
        returnAttempts++;
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        if (returnAttempts == 1) {
          return http.Response(
            jsonEncode({
              'code': 'PIN_REQUIRED',
              'message': 'Manager elevation required',
            }),
            403,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({'id': 'ret-new', 'status': 'approved'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' &&
          request.url.path.endsWith('/auth/pin/verify')) {
        return http.Response(
          jsonEncode({'elevation_token': 'pos-ret-tok'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();

    // App-bar entry point for the in-store POS return.
    await tester.tap(find.byIcon(Icons.add_shopping_cart));
    await tester.pumpAndSettle();
    expect(find.text('In-Store POS Return'), findsOneWidget);

    final fields = find.descendant(
        of: find.byType(AlertDialog), matching: find.byType(TextField));
    await tester.enterText(fields.at(0), 'INV-2026-00001');
    await tester.enterText(fields.at(1), 'var-99');
    await tester.tap(find.widgetWithText(FilledButton, 'Process Return'));
    // The submit button shows an indeterminate spinner while the PIN dialog
    // is open, so pumpAndSettle never settles — use bounded pumps.
    for (var i = 0; i < 10; i += 1) {
      await tester.pump(const Duration(milliseconds: 100));
    }

    // First attempt was rejected with PIN_REQUIRED → elevation prompt.
    expect(find.text('Manager Authorization'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Manager PIN (4–6 digits)'), '1234');
    await tester.tap(find.text('Authorize'));
    await tester.pumpAndSettle();

    expect(returnAttempts, 2);
    expect(idemKeys, hasLength(2));
    expect(idemKeys[0], isNotEmpty);
    expect(idemKeys[0].length, 36); // uuid v4
    expect(idemKeys[0], idemKeys[1]); // retry reused the same key
    expect(find.text('POS Return processed successfully.'), findsOneWidget);
  });

  testWidgets('POS return reuses a persisted Idempotency-Key after cancel and reopen (AUD-C2-022)',
      (WidgetTester tester) async {
    final idemKeys = <String>[];
    var submission = 0;
    api.client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [], 'meta': {'total': 0}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && request.url.path.endsWith('/pos/returns')) {
        submission++;
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        if (submission == 1) {
          // The return may have committed server-side, but the 15s wait
          // expires with no response; the dialog surfaces the error.
          throw TimeoutException('response lost');
        }
        return http.Response(
          jsonEncode({'id': 'ret-new2', 'status': 'approved'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();

    Future<void> submitOnce() async {
      await tester.tap(find.byIcon(Icons.add_shopping_cart));
      await tester.pumpAndSettle();
      final fields = find.descendant(
          of: find.byType(AlertDialog), matching: find.byType(TextField));
      await tester.enterText(fields.at(0), 'INV-2026-00077');
      await tester.enterText(fields.at(1), 'var-77');
      await tester.tap(find.widgetWithText(FilledButton, 'Process Return'));
      // The submit button spins during the call; bounded pumps avoid a hang.
      for (var i = 0; i < 10; i += 1) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    // First attempt: timeout → error shown, dialog re-enabled.
    await submitOnce();
    expect(find.textContaining('TimeoutException'), findsOneWidget);
    expect(idemKeys, hasLength(1));

    // Cancel and reopen for the SAME return (new dialog instance).
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);

    await submitOnce();
    await tester.pumpAndSettle();

    expect(submission, 2);
    expect(idemKeys, hasLength(2));
    expect(idemKeys[0], isNotEmpty);
    expect(idemKeys[0].length, 36); // uuid v4
    expect(idemKeys[0], idemKeys[1]); // persisted key reused after reopen
    expect(find.text('POS Return processed successfully.'), findsOneWidget);

    // AUD-C2-022: the pending key is cleared once the return commits.
    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getKeys().where((k) => k.startsWith('posReturnIdemKey:')),
      isEmpty,
    );
  });

  testWidgets(
      'POS return with a different reason after a lost response gets a fresh key (AUD-C3-023)',
      (WidgetTester tester) async {
    final idemKeys = <String>[];
    var submission = 0;
    api.client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [], 'meta': {'total': 0}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && request.url.path.endsWith('/pos/returns')) {
        submission++;
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        if (submission == 1) {
          throw TimeoutException('response lost');
        }
        return http.Response(
          jsonEncode({'id': 'ret-new3', 'status': 'approved'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();

    Future<void> submitOnce(
        {required String invoice,
        required String variant,
        required String reason}) async {
      await tester.tap(find.byIcon(Icons.add_shopping_cart));
      await tester.pumpAndSettle();
      final fields = find.descendant(
          of: find.byType(AlertDialog), matching: find.byType(TextField));
      await tester.enterText(fields.at(0), invoice);
      await tester.enterText(fields.at(1), variant);
      await tester.enterText(fields.at(3), reason);
      await tester.tap(find.widgetWithText(FilledButton, 'Process Return'));
      for (var i = 0; i < 10; i += 1) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    await submitOnce(
      invoice: 'INV-2026-00300',
      variant: 'var-300',
      reason: 'Customer in-store return',
    );
    expect(find.textContaining('TimeoutException'), findsOneWidget);
    expect(idemKeys, hasLength(1));

    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();

    // Same invoice/variant/qty but a DIFFERENT reason: it is a different
    // submission identity, so it must not reuse the lost-response key.
    await submitOnce(
      invoice: 'INV-2026-00300',
      variant: 'var-300',
      reason: 'Size too small',
    );
    await tester.pumpAndSettle();

    expect(submission, 2);
    expect(idemKeys, hasLength(2));
    expect(idemKeys[1], isNot(idemKeys[0]));
    expect(find.text('POS Return processed successfully.'), findsOneWidget);

    // The second (different-reason) identity was cleared on success. The
    // original lost-response key is deliberately retained: it is scoped to
    // the payload that MAY have committed, so an exact retry can still replay
    // it instead of double-refunding.
    final prefs = await SharedPreferences.getInstance();
    final keys = prefs
        .getKeys()
        .where((k) => k.startsWith('posReturnIdemKey:'))
        .toList();
    expect(keys, hasLength(1));
    expect(keys.single, contains('Customer in-store return'));
    expect(keys.single, isNot(contains('Size too small')));
  });

  testWidgets(
      'POS return normalizes the invoice and recovers from a reused key with confirmation (AUD-C3-023)',
      (WidgetTester tester) async {
    final idemKeys = <String>[];
    var submission = 0;
    api.client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path.endsWith('/returns')) {
        return http.Response(
          jsonEncode({'data': [], 'meta': {'total': 0}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.method == 'POST' && request.url.path.endsWith('/pos/returns')) {
        submission++;
        idemKeys.add(request.headers['idempotency-key'] ?? '');
        if (submission == 1) {
          throw TimeoutException('response lost');
        }
        if (submission == 2) {
          // The stored key was first used with a differently-cased invoice, so
          // the server's payload hash differs → IDEMPOTENCY_KEY_REUSED.
          return http.Response(
            jsonEncode({
              'code': 'IDEMPOTENCY_KEY_REUSED',
              'message': 'Idempotency-Key was already used with a different return payload',
            }),
            409,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({'id': 'ret-new4', 'status': 'approved'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();

    Future<void> submitOnce(String invoice) async {
      await tester.tap(find.byIcon(Icons.add_shopping_cart));
      await tester.pumpAndSettle();
      final fields = find.descendant(
          of: find.byType(AlertDialog), matching: find.byType(TextField));
      await tester.enterText(fields.at(0), invoice);
      await tester.enterText(fields.at(1), 'var-400');
      await tester.tap(find.widgetWithText(FilledButton, 'Process Return'));
      for (var i = 0; i < 10; i += 1) {
        await tester.pump(const Duration(milliseconds: 100));
      }
    }

    // Lower-case invoice is persisted under the normalised identity.
    await submitOnce('inv-400');
    expect(find.textContaining('TimeoutException'), findsOneWidget);
    expect(idemKeys, hasLength(1));

    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();

    // Re-typed with different casing: the normalised identity finds the same
    // pending key, so the retry is a true replay (not a double refund). The
    // submit button spins while the 409 confirmation dialog is open, so do not
    // pumpAndSettle here.
    await submitOnce('INV-400');
    await tester.pump(const Duration(milliseconds: 100));

    expect(submission, 2);
    expect(idemKeys[1], idemKeys[0]); // normalisation reused the pending key
    // The 409 offers an explicit staff confirmation rather than dead-ending.
    expect(
      find.text(
          'A previous submission of this return has different details. Record it as a new return?'),
      findsOneWidget,
    );

    await tester.tap(find.widgetWithText(FilledButton, 'Confirm'));
    for (var i = 0; i < 10; i += 1) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    await tester.pumpAndSettle();

    expect(submission, 3);
    expect(idemKeys[2], isNot(idemKeys[1])); // fresh key after confirmation
    expect(find.text('POS Return processed successfully.'), findsOneWidget);

    final prefs = await SharedPreferences.getInstance();
    expect(
      prefs.getKeys().where((k) => k.startsWith('posReturnIdemKey:')),
      isEmpty,
    );
  });

  testWidgets('SYS3-MOB-003: Returns paginates with Prev/Next driven by meta.total',
      (WidgetTester tester) async {
    final returns = List.generate(
      25,
      (i) => {
        'id': 'ret-$i',
        'order_id': 'ord-$i',
        'order_item_id': 'item-$i',
        'customer_phone': '+92300111223$i',
        'reason': 'Damaged',
        'requested_qty': 1,
        'status': 'pending',
        'resolution': null,
        'created_at': '2026-11-15T10:00:00Z',
        'order_number': 'ORD-2026-${i.toString().padLeft(5, '0')}',
        'item_name': 'Item $i',
        'sku': 'SKU-$i',
      },
    );
    final requestedPages = <String>[];
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/returns')) {
        requestedPages.add(request.url.queryParameters['page'] ?? '');
        return http.Response(
          jsonEncode({'data': returns, 'meta': {'total': 25}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();

    expect(find.text('Next'), findsOneWidget);
    expect(find.text('Previous'), findsOneWidget);

    // The pager footer sits under a transient overlay on the 800x600 test
    // surface (an animated barrier absorbs pointer hits at the footer's
    // offset), so drive the button's callback directly — presence + enabled
    // state are asserted above via findsOneWidget.
    final nextBtn = tester.widget<TextButton>(
      find.widgetWithText(TextButton, 'Next')
    );
    expect(nextBtn.onPressed, isNotNull);
    nextBtn.onPressed!.call();
    await tester.pumpAndSettle();

    expect(requestedPages.last, '2');
  });

  testWidgets('SYS3-MOB-004: 409 ALREADY_RESOLVED maps to a notice + refresh',
      (WidgetTester tester) async {
    var getCalls = 0;
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/returns/ret-1/approve')) {
        return http.Response(
          jsonEncode({
            'code': 'ALREADY_RESOLVED',
            'message': 'Return request already resolved',
          }),
          409,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path.endsWith('/returns')) {
        getCalls++;
        return http.Response(
          jsonEncode({'data': [mockReturns.first], 'meta': {'total': 1}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{"error":"not found"}', 404);
    });

    await tester.pumpWidget(localizedApp(const ReturnsScreen()));
    await tester.pumpAndSettle();
    expect(getCalls, 1);

    await tester.tap(find.text('Refund'));
    await tester.pumpAndSettle();

    expect(find.text('This return request was already resolved.'), findsOneWidget);
    expect(getCalls, 2); // the screen refreshed after mapping to success
  });
}
