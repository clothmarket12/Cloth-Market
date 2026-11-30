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
}
