// mob-03 / 0.19: syncNow idempotency-probe behavior — a sale that committed
// server-side must be confirmed via the hash-agnostic probe, never re-submitted
// into a 409 IDEMPOTENCY_KEY_REUSED loop.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/offline_queue.dart';

const _receipt = {
  'order': {'id': 'o-1', 'number': 'ORD-2026-00001', 'totalPaisa': 150000},
  'invoice': {'id': 'i-1', 'number': 'INV-2026-00001', 'totalPaisa': 150000},
  'change_due_paisa': 0,
};

Future<void> _enqueueSale(String id) async {
  await pendingSales.enqueue(
    id: id,
    items: [
      {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000, 'name': 'Kurta', 'sku': 'KAM-1'},
    ],
    payments: [
      {'method': 'cash', 'amountPaisa': 150000},
    ],
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await pendingSales.clear();
    await pendingSales.load(); // resets the AUD-C1-031 corruption counters
    api.tenantId = '11111111-1111-4111-8111-111111111111';
    api.userId = '00000000-0000-4000-8000-000000000002';
    api.accessToken = null;
    api.refreshToken = null;
  });

  test('syncNow confirms a committed sale via the probe and never re-creates a cart', () async {
    final log = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        log.add('PROBE');
        return http.Response(jsonEncode({'status': 'completed', 'receipt': _receipt}), 200,
            headers: {'content-type': 'application/json'});
      }
      log.add(request.method + ' ' + path);
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    expect(log, ['PROBE']);
    expect(pendingSales.items, isEmpty);
  });

  test('syncNow keeps a sale pending when the probe reports in_progress', () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'in_progress', 'receipt': null}), 200,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    expect(pendingSales.items.length, 1);
    expect(pendingSales.items.first.status, 'pending');
    expect(pendingSales.items.first.lastError, isNull);
  });

  test('syncNow replays a pending sale through one POST /pos/checkout', () async {
    final log = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        log.add('PROBE');
        return http.Response(jsonEncode({'status': 'not_found', 'receipt': null}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        log.add('CHECKOUT');
        return http.Response(jsonEncode(_receipt), 201,
            headers: {'content-type': 'application/json'});
      }
      log.add(request.method + ' ' + path);
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    // PERF-014: one atomic checkout call replaces the create-cart + N item
    // POST sequence; no /pos/carts traffic at all.
    expect(log, ['PROBE', 'CHECKOUT']);
    expect(pendingSales.items, isEmpty);
  });

  test('syncNow treats 409 IDEMPOTENCY_KEY_REUSED as verified when the probe confirms completion', () async {
    final log = <String>[];
    var probeCalls = 0;
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        probeCalls += 1;
        log.add('PROBE$probeCalls');
        if (probeCalls == 1) {
          return http.Response(jsonEncode({'status': 'not_found', 'receipt': null}), 200,
              headers: {'content-type': 'application/json'});
        }
        return http.Response(jsonEncode({'status': 'completed', 'receipt': _receipt}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        log.add('CHECKOUT');
        return http.Response(
            jsonEncode({'code': 'IDEMPOTENCY_KEY_REUSED', 'message': 'already used'}), 409,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    // PERF-014 review fix: a same-payload retry of POST /pos/checkout can
    // 409 IDEMPOTENCY_KEY_REUSED (direct-checkout request hash differs from
    // the legacy cart-path hash) — the hash-agnostic probe still confirms
    // the committed sale, never a double charge.
    expect(log, ['PROBE1', 'CHECKOUT', 'PROBE2']);
    expect(pendingSales.items, isEmpty);
    expect(pendingSales.failedCount, 0);
  });

  test('syncNow flags lastAttemptReachedServer=false on a network failure', () async {
    api.client = MockClient((request) async => throw http.ClientException('connection refused'));
    await _enqueueSale('sale-1');
    await pendingSales.syncNow();
    expect(pendingSales.items.single.status, 'pending');
    expect(pendingSales.lastAttemptReachedServer, isFalse);
  });

  test('syncBackoff ladder doubles per failure and caps at 5 minutes', () {
    expect(syncBackoff(0), const Duration(seconds: 15));
    expect(syncBackoff(1), const Duration(seconds: 30));
    expect(syncBackoff(4), const Duration(seconds: 240));
    expect(syncBackoff(5), const Duration(seconds: 300));
    expect(syncBackoff(99), const Duration(minutes: 5));
  });

  test('load salvages corrupt rows and keeps the valid sales (AUD-C1-031)', () async {
    final valid = PendingSale(
      id: 'sale-valid',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      deviceId: 'flutter-pos',
      createdAt: '2026-11-30T10:00:00.000Z',
    ).toJson();
    // Second row is unreadable (missing id/items/deviceId) and would have
    // thrown the old all-or-nothing deserializer.
    final raw = jsonEncode([valid, {'id': 'broken-row'}]);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('pendingSales', raw);
    await prefs.remove(PendingSalesStore.corruptSalvageKey);

    await pendingSales.load();

    // Valid sale survives; the malformed row is dropped and counted.
    expect(pendingSales.items.map((s) => s.id), ['sale-valid']);
    expect(pendingSales.corruptRowsDropped, 1);
    expect(pendingSales.hasCorruptSalvage, isTrue);
    // The original blob is copied verbatim to the salvage key BEFORE any
    // later _persist can overwrite the live queue.
    expect(prefs.getString(PendingSalesStore.corruptSalvageKey), raw);

    // A subsequent mutation rewrites the live key from survivors only, but
    // must never destroy the salvage copy.
    await pendingSales.enqueue(
      id: 'sale-2',
      items: [
        {'variantId': 'var-2', 'qty': 1, 'unitPricePaisa': 50000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 50000},
      ],
    );
    expect(prefs.getString(PendingSalesStore.corruptSalvageKey), raw);
    expect(pendingSales.items.map((s) => s.id).toSet(),
        {'sale-valid', 'sale-2'});
  });

  test('load salvages a wholly unreadable queue blob instead of wiping it (AUD-C1-031)',
      () async {
    const raw = '<<not a json array>>';
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('pendingSales', raw);
    await prefs.remove(PendingSalesStore.corruptSalvageKey);

    await pendingSales.load();

    expect(pendingSales.items, isEmpty);
    expect(pendingSales.corruptRowsDropped, 1);
    expect(pendingSales.hasCorruptSalvage, isTrue);
    expect(prefs.getString(PendingSalesStore.corruptSalvageKey), raw);
  });

  test('syncNow marks a 403 PIN_REQUIRED replay as a resolvable failed sale (AUD-C4-022)',
      () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'not_found'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        return http.Response(
            jsonEncode({'code': 'PIN_REQUIRED', 'message': 'Staff PIN required'}),
            403,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await pendingSales.enqueue(
      id: 'sale-pin',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      // The single-use token was consumed by the discount apply before the
      // checkout response was lost, so every replay fails PIN_REQUIRED.
      elevationToken: 'burned-token',
    );

    await pendingSales.syncNow();

    final sale = pendingSales.items.single;
    // Not transient: it must surface in the dead-letter resolution UI so the
    // cashier can re-verify the PIN instead of retrying forever.
    expect(sale.status, 'failed');
    expect(sale.conflictType, ConflictType.pinRequired);
    expect(sale.lastError, contains('PIN_REQUIRED'));
    // The burned token is dropped so a later replay cannot reuse it.
    expect(sale.elevationToken, isNull);
    expect(pendingSales.failedCount, 1);
  });

  test('SYS-MOB-007: a 403 other than PIN_REQUIRED fails instead of looping pending',
      () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'not_found'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        return http.Response(
            jsonEncode({'code': 'FORBIDDEN', 'message': 'forbidden'}), 403,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-403');
    await pendingSales.syncNow();

    // A permanent business rejection must surface in the dead-letter UI.
    final sale = pendingSales.items.single;
    expect(sale.status, 'failed');
    expect(sale.lastError, contains('FORBIDDEN'));
    expect(pendingSales.failedCount, 1);
  });

  test('SYS-MOB-007: TENANT_UNAVAILABLE 403 becomes a failed sale with the reason',
      () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'not_found'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        return http.Response(
            jsonEncode({
              'code': 'TENANT_UNAVAILABLE',
              'message': 'Shop subscription is not active'
            }),
            403,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-tenant');
    await pendingSales.syncNow();

    final sale = pendingSales.items.single;
    expect(sale.status, 'failed');
    expect(sale.lastError, contains('TENANT_UNAVAILABLE'));
  });

  test('SYS-MOB-007: 401 and 5xx stay transient (pending) for the next cycle',
      () async {
    for (final status in [401, 503]) {
      await pendingSales.clear();
      api.client = MockClient((request) async {
        final path = request.url.path;
        if (request.method == 'GET' &&
            path.contains('/pos/checkout/idempotency/')) {
          return http.Response(jsonEncode({'status': 'not_found'}), 200,
              headers: {'content-type': 'application/json'});
        }
        if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
          return http.Response(
              jsonEncode({'code': 'UNAVAILABLE', 'message': 'retry later'}),
              status,
              headers: {'content-type': 'application/json'});
        }
        return http.Response('{"message":"unexpected"}', 500);
      });
      await _enqueueSale('sale-$status');
      await pendingSales.syncNow();
      expect(pendingSales.items.single.status, 'pending', reason: 'HTTP $status');
      expect(pendingSales.failedCount, 0, reason: 'HTTP $status');
    }
  });

  test('SYS-MOB-001: a committed total that differs from the cash collected is not dropped',
      () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'not_found'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        // Server re-priced the queued sale (e.g. a price increase) and
        // committed at 160000 while 150000 was collected. The explicit
        // top-level total_paisa (SYS-MOB-001 contract) is authoritative.
        return http.Response(
            jsonEncode({
              'order': {'id': 'o-1', 'number': 'ORD-1', 'totalPaisa': 150000},
              'invoice': {'id': 'i-1', 'number': 'INV-1', 'totalPaisa': 160000},
              'change_due_paisa': 0,
              'total_paisa': 160000,
              'order_number': 'ORD-1',
            }),
            201,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await pendingSales.enqueue(
      id: 'sale-price',
      netPaidPaisa: 150000,
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
    );
    await pendingSales.syncNow();

    final sale = pendingSales.items.single;
    expect(sale.status, 'failed');
    expect(sale.conflictType, ConflictType.priceChanged);
    expect(sale.lastError, contains('PRICE_CHANGED'));
    expect(sale.lastError, contains('160000'));
    expect(sale.lastError, contains('150000'));

    // A second sync must NOT silently drop the committed mismatch.
    final before = pendingSales.items.length;
    await pendingSales.syncNow();
    expect(pendingSales.items.length, before);
  });

  test('SYS-MOB-001: a legacy row (no netPaidPaisa) is not falsely flagged on change',
      () async {
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' &&
          path.contains('/pos/checkout/idempotency/')) {
        return http.Response(jsonEncode({'status': 'not_found'}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/checkout')) {
        return http.Response(
            jsonEncode({
              'order': {'id': 'o-2', 'number': 'ORD-2', 'totalPaisa': 150000},
              'invoice': {'id': 'i-2', 'number': 'INV-2', 'totalPaisa': 150000},
              'change_due_paisa': 10000,
              'total_paisa': 150000,
            }),
            201,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    // Legacy sale: only the tendered sum (160000) is known; 10000 was change.
    await pendingSales.enqueue(
      id: 'sale-legacy',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 160000},
      ],
    );
    await pendingSales.syncNow();

    expect(pendingSales.items, isEmpty,
        reason: 'no netPaidPaisa -> cannot reconcile, confirm normally');
  });

  test('SYS-MOB-001: INVALID_PAYMENT maps to the priceChanged conflict type', () {
    expect(
      ConflictType.fromError('INVALID_PAYMENT: tendered amount is less than total'),
      ConflictType.priceChanged,
    );
  });

  test('SYS4-MOB-003: buildOfflineDiscount uses the exact amount paisa, not double * 100', () {
    // Percent discounts keep the whole-percent integer.
    expect(buildOfflineDiscount('percent', 13.0, 0), {'type': 'percent', 'value': 13});
    expect(buildOfflineDiscount('percent', 0, 0), isNull);

    // An amount discount derives from the exact comma-aware paisa integer.
    expect(buildOfflineDiscount('amount', 0, 150000), {'type': 'amount', 'value': 150000});

    // The regression: a comma-formatted '1,500' double-parses to 0, so the old
    // `chargeDiscountValue * 100` derivation dropped the discount entirely.
    // The exact paisa path must commit the same 150000 the display used.
    expect(buildOfflineDiscount('amount', 0, 150000), {'type': 'amount', 'value': 150000});
    expect(buildOfflineDiscount('amount', 0, 0), isNull);
  });

  test('SYS4-MOB-001: updateSaleItems corrects/clears a stranded customer phone', () async {
    await pendingSales.enqueue(
      id: 'sale-phone',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      customerPhone: '0345', // would 400 on replay (too short)
    );

    // Replace with a valid phone.
    await pendingSales.updateSaleItems(
      'sale-phone',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      customerPhone: '03001234567',
    );
    expect(pendingSales.items.single.customerPhone, '03001234567');

    // Clearing (empty string) removes the phone so the sale replays without it.
    await pendingSales.updateSaleItems(
      'sale-phone',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      customerPhone: '',
    );
    expect(pendingSales.items.single.customerPhone, isNull);

    // Omitting the parameter keeps the existing phone.
    await pendingSales.updateSaleItems(
      'sale-phone',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
      customerPhone: '03450000000',
    );
    await pendingSales.updateSaleItems(
      'sale-phone',
      items: [
        {'variantId': 'var-1', 'qty': 1, 'unitPricePaisa': 150000},
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 150000},
      ],
    );
    expect(pendingSales.items.single.customerPhone, '03450000000');
  });

  test('updateSaleItems/discardSaleWithAudit report whether the sale existed (AUD-C4-021)',
      () async {
    await _enqueueSale('sale-bool');
    expect(
      await pendingSales.updateSaleItems(
        'sale-bool',
        items: [
          {'variantId': 'var-1', 'qty': 2, 'unitPricePaisa': 150000},
        ],
        payments: [
          {'method': 'cash', 'amountPaisa': 300000},
        ],
      ),
      isTrue,
    );
    expect(
      await pendingSales.updateSaleItems(
        'already-synced',
        items: const [],
        payments: const [],
      ),
      isFalse,
    );
    expect(
      await pendingSales.discardSaleWithAudit('sale-bool', reason: 'test'),
      isTrue,
    );
    expect(
      await pendingSales.discardSaleWithAudit('sale-bool', reason: 'test'),
      isFalse,
    );
  });
}
