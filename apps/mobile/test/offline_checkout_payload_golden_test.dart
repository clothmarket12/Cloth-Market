// SYS-TST-011: cross-platform offline money-path contract.
//
// The offline queue replays a queued sale with POST /pos/checkout. The API's
// SingleCheckoutDto (apps/api/src/modules/pos/dto/pos.dto.ts) is the contract
// authority; this test pins the EXACT JSON shape the Dart serializer emits
// against a committed golden fixture, so a field rename/drift on either side
// fails CI instead of surfacing in a merchant's shop.
//
// Deliberately asserted:
//   - items carry only variantId + qty (the server re-resolves price/tax/
//     stock; sending unitPricePaisa would be ignored at best, misleading at
//     worst),
//   - payments carry only method + amountPaisa,
//   - optional discount/customer are omitted when absent.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/offline_queue.dart';

PendingSale _sale({
  Map<String, dynamic>? discount,
  String? customerPhone,
}) =>
    PendingSale(
      id: 'idem-golden',
      deviceId: 'flutter-pos',
      createdAt: '2026-11-30T10:00:00.000Z',
      items: [
        {
          'variantId': 'var-1',
          'qty': 2,
          'unitPricePaisa': 150000,
          'name': 'Kurta',
          'sku': 'KUR-1',
          'taxClass': 'std',
        },
        {
          'variantId': 'var-2',
          'qty': 1,
          'unitPricePaisa': 150000,
          'name': 'Shalwar',
          'sku': 'SHA-1',
          'taxClass': 'std',
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 450000},
      ],
      discount: discount,
      customerPhone: customerPhone,
    );

void main() {
  test('golden: full discount + customer payload matches the API contract fixture',
      () {
    final payload = buildCheckoutReplayPayload(_sale(
      discount: {'type': 'percent', 'value': 10},
      customerPhone: '+923001234567',
    ));

    final fixture = jsonDecode(
      File('test/golden/offline_checkout_replay_payload.json').readAsStringSync(),
    ) as Map<String, dynamic>;

    expect(payload, equals(fixture));
  });

  test('golden: optional discount/customer are omitted, never null', () {
    final payload = buildCheckoutReplayPayload(_sale());
    expect(payload.containsKey('discount'), isFalse);
    expect(payload.containsKey('customer'), isFalse);
  });

  test('golden: items never leak queue-only fields (price/name/sku/taxClass)', () {
    final payload = buildCheckoutReplayPayload(_sale());
    final items = (payload['items'] as List).cast<Map<String, dynamic>>();
    for (final item in items) {
      expect(item.keys.toSet(), {'variantId', 'qty'});
    }
    final payments = (payload['payments'] as List).cast<Map<String, dynamic>>();
    for (final p in payments) {
      expect(p.keys.toSet(), {'method', 'amountPaisa'});
    }
    // Top-level keys are exactly the DTO surface.
    expect(payload.keys.toSet(), {'device_id', 'items', 'payments'});
  });
}
