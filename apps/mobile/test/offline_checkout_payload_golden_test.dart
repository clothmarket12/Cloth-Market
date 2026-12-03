// SYS-TST-011 / SYS2-TST-006: cross-platform offline money-path contract.
//
// The offline queue replays a queued sale with POST /pos/checkout. The API's
// SingleCheckoutDto (apps/api/src/modules/pos/dto/pos.dto.ts) is the contract
// authority; this test pins the EXACT JSON shape the Dart serializer emits
// against a committed golden fixture, so a field rename/drift fails CI instead
// of surfacing in a merchant's shop.
//
// SYS2-TST-006: the fixture is the SINGLE source of truth both sides consume —
// the API-side contract check is apps/api/scripts/e2e.ts section 46
// ("46. SYS-TST-011: offline replay payload contract"). It seeds the two
// variants the fixture's `var-1`/`var-2` item placeholders reference, then
// POSTs this exact file to POST /pos/checkout (rebinding only those two
// placeholders onto the seeded UUIDs, in order) and asserts the live API
// accepts it and honors the committed discount/customer/payments. The tests
// below therefore also enforce that the fixture is a VALID SingleCheckoutDto
// (integer qty / amountPaisa / discount value, allowed discount type, phone
// shape), so a hand-edit here cannot silently produce something the server
// rejects.
//
// Deliberately asserted:
//   - items carry only variantId + qty (the server re-resolves price/tax/
//     stock; sending unitPricePaisa would be ignored at best, misleading at
//     worst),
//   - payments carry only method + amountPaisa,
//   - optional discount/customer are omitted when absent,
//   - every numeric DTO field is a JSON integer (class-validator @IsInt
//     rejects `10.0`), and the percent discount is a whole number.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:clothmarket_mobile/offline_queue.dart';

// packages/shared/src/contracts.ts PHONE_PATTERN — the DTO's phone gate.
final RegExp _phonePattern = RegExp(r'^\+?[0-9\s-]{10,18}$');

// SYS5-MOB-005: device_id must be the app's per-install UUID shape, never the
// shared 'flutter-pos' sentinel. The fixture pins the field name and shape;
// the value here is a representative UUID (the live value differs per
// install).
final RegExp _uuidShape =
    RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
const _goldenDeviceId = '4b6f0c1e-9a3d-4f2b-8c5e-7a1d2e3f4a5b';

Map<String, dynamic> _fixture() => jsonDecode(
      File('test/golden/offline_checkout_replay_payload.json').readAsStringSync(),
    ) as Map<String, dynamic>;

PendingSale _sale({
  Map<String, dynamic>? discount,
  String? customerPhone,
}) =>
    PendingSale(
      id: 'idem-golden',
      deviceId: _goldenDeviceId,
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

    expect(payload, equals(_fixture()));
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

  test('SYS2-TST-006: the committed fixture is a valid SingleCheckoutDto', () {
    final fixture = _fixture();

    // device_id: optional string, but when present must be a string —
    // and SYS5-MOB-005 pins it to the per-install UUID shape the app now
    // generates (never the shared 'flutter-pos' sentinel).
    expect(fixture['device_id'], isA<String>());
    expect(fixture['device_id'], matches(_uuidShape));

    // items: @IsArray @ArrayMinSize(1) of AddItemDto (variantId string,
    // @IsInt @Min(1) qty). The golden does not send barcode/sku.
    final items = (fixture['items'] as List).cast<Map<String, dynamic>>();
    expect(items, isNotEmpty);
    for (final item in items) {
      expect(item['variantId'], isA<String>());
      expect(item['qty'], isA<int>(), reason: 'qty must be a JSON int');
      expect(item['qty'] as int, greaterThanOrEqualTo(1));
      expect(item.keys.toSet(), {'variantId', 'qty'});
    }

    // discount: DiscountDto — type in {percent,amount}, @IsInt @Min(0) value.
    final discount = fixture['discount'] as Map<String, dynamic>?;
    expect(discount, isNotNull);
    expect(const {'percent', 'amount'}, contains(discount!['type']));
    expect(discount['value'], isA<int>(),
        reason: 'percent value must be a whole JSON int');
    expect(discount['value'] as int, greaterThanOrEqualTo(0));

    // customer: CheckoutCustomerDto — optional phone matching PHONE_PATTERN.
    final customer = fixture['customer'] as Map<String, dynamic>?;
    expect(customer, isNotNull);
    expect(_phonePattern.hasMatch(customer!['phone'] as String), isTrue);

    // payments: @IsArray @ArrayMinSize(1) of PaymentLineDto (cash, int >= 0).
    final payments = (fixture['payments'] as List).cast<Map<String, dynamic>>();
    expect(payments, isNotEmpty);
    for (final p in payments) {
      expect(p['method'], 'cash');
      expect(p['amountPaisa'], isA<int>(),
          reason: 'amountPaisa must be a JSON int');
      expect(p['amountPaisa'] as int, greaterThanOrEqualTo(0));
      expect(p.keys.toSet(), {'method', 'amountPaisa'});
    }
  });

  test('SYS2-TST-006: the fixture round-trips without changing integer types',
      () {
    final fixture = _fixture();
    final encoded = jsonEncode(fixture);
    // A serialized double would appear as `10.0` / `450000.0`; class-validator
    // @IsInt rejects those. Pin the wire shape so the API consumer sees ints.
    expect(encoded, isNot(contains('.0')));
    expect(jsonDecode(encoded), equals(fixture));
  });
}
