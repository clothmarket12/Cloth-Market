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

  test('syncNow proceeds with a normal checkout when the probe reports not_found', () async {
    final log = <String>[];
    api.client = MockClient((request) async {
      final path = request.url.path;
      if (request.method == 'GET' && path.contains('/pos/checkout/idempotency/')) {
        log.add('PROBE');
        return http.Response(jsonEncode({'status': 'not_found', 'receipt': null}), 200,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        log.add('CREATE_CART');
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        log.add('CHECKOUT');
        return http.Response(jsonEncode(_receipt), 201,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    expect(log, ['PROBE', 'CREATE_CART', 'CHECKOUT']);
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
      if (request.method == 'POST' && path.endsWith('/pos/carts')) {
        log.add('CREATE_CART');
        return http.Response(jsonEncode({'id': 'cart-1'}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/items')) {
        return http.Response(jsonEncode({'totalPaisa': 150000}), 201,
            headers: {'content-type': 'application/json'});
      }
      if (request.method == 'POST' && path.endsWith('/checkout')) {
        log.add('CHECKOUT');
        return http.Response(
            jsonEncode({'code': 'IDEMPOTENCY_KEY_REUSED', 'message': 'already used'}), 409,
            headers: {'content-type': 'application/json'});
      }
      return http.Response('{"message":"unexpected"}', 500);
    });

    await _enqueueSale('sale-1');
    await pendingSales.syncNow();

    expect(log, ['PROBE1', 'CREATE_CART', 'CHECKOUT', 'PROBE2']);
    expect(pendingSales.items, isEmpty);
    expect(pendingSales.failedCount, 0);
  });
}
