// SYS-UX-013 / SYS-MOB-002 / SYS-MOB-004 / SYS-PERF-011 helpers.
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/models.dart';

Map<String, dynamic> _product({
  required String id,
  String status = 'active',
  String name = 'Kurta',
  int price = 150000,
  String? barcode,
}) =>
    {
      'id': id,
      'name': name,
      'taxClass': 'std',
      'status': status,
      'variants': [
        {
          'id': '$id-var',
          'sku': '$id-SKU',
          'pricePaisa': price,
          'stock': 5,
          'barcode': barcode,
        },
      ],
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api.tenantId = '11111111-1111-4111-8111-111111111111';
    api.accessToken = null;
    api.baseUrl = 'http://10.0.2.2:3000/api/v1';
  });

  group('parsePaisaFromDecimalString (SYS-UX-013)', () {
    test('keeps exact paisa instead of rounding to whole rupees', () {
      expect(parsePaisaFromDecimalString('1500.50'), 150050);
      expect(parsePaisaFromDecimalString('1501'), 150100);
      // SYS3-XSYS-003: >2 decimals are REJECTED (null) — the same contract as
      // the dashboard's toHundredths, so a 1.005-style input can never commit
      // different paisa on mobile vs web.
      expect(parsePaisaFromDecimalString('1.005'), isNull);
      expect(parsePaisaFromDecimalString('1.00'), 100);
      expect(parsePaisaFromDecimalString('1.05'), 105);
      expect(parsePaisaFromDecimalString('0.05'), 5);
      expect(parsePaisaFromDecimalString(' 12.34 '), 1234);
      expect(parsePaisaFromDecimalString('1,500.50'), 150050);
    });

    test('rejects malformed / over-precise input', () {
      expect(parsePaisaFromDecimalString(''), isNull);
      expect(parsePaisaFromDecimalString('abc'), isNull);
      expect(parsePaisaFromDecimalString('1.234'), isNull);
      expect(parsePaisaFromDecimalString('1.'), isNull);
    });
  });

  group('isPrivateLanHost (SYS-MOB-002)', () {
    test('allows loopback and RFC1918 / link-local literals', () {
      expect(isPrivateLanHost('localhost'), isTrue);
      expect(isPrivateLanHost('127.0.0.1'), isTrue);
      expect(isPrivateLanHost('10.0.2.2'), isTrue);
      expect(isPrivateLanHost('192.168.1.50'), isTrue);
      expect(isPrivateLanHost('172.16.0.5'), isTrue);
      expect(isPrivateLanHost('172.31.255.254'), isTrue);
      expect(isPrivateLanHost('169.254.1.2'), isTrue);
    });

    test('rejects public hosts and non-IP hostnames', () {
      expect(isPrivateLanHost('8.8.8.8'), isFalse);
      expect(isPrivateLanHost('172.32.0.1'), isFalse);
      expect(isPrivateLanHost('example.com'), isFalse);
    });

    test('cleartext to a public host is rejected before any request', () async {
      api.baseUrl = 'http://shop.example.com/api/v1';
      api.client = MockClient((request) async => http.Response('{}', 200));
      await expectLater(
        api.get('/products'),
        throwsA(isA<ApiException>().having(
            (e) => e.code, 'code', 'CLEARTEXT_HOST_REJECTED')),
      );
    });
  });

  group('isReleaseAndroidCleartextHost / isCleartextAllowedForCurrentBuild (SYS-MOB-002)', () {
    test('release allow-list accepts only the NSC whitelist literals', () {
      expect(isReleaseAndroidCleartextHost('localhost'), isTrue);
      expect(isReleaseAndroidCleartextHost('127.0.0.1'), isTrue);
      expect(isReleaseAndroidCleartextHost('10.0.2.2'), isTrue);
      expect(isReleaseAndroidCleartextHost('10.0.3.2'), isTrue);
      expect(isReleaseAndroidCleartextHost(' 10.0.2.2 '), isTrue);
      // A real self-hosted LAN shop IP is NOT in the release allow-list.
      expect(isReleaseAndroidCleartextHost('192.168.1.50'), isFalse);
      expect(isReleaseAndroidCleartextHost('10.0.0.5'), isFalse);
      expect(isReleaseAndroidCleartextHost('172.16.0.5'), isFalse);
      expect(isReleaseAndroidCleartextHost('169.254.1.2'), isFalse);
      expect(isReleaseAndroidCleartextHost('8.8.8.8'), isFalse);
      expect(isReleaseAndroidCleartextHost('example.com'), isFalse);
    });

    test('current-build guard (test runner = non-release) keeps the private-LAN rule',
        () {
      // flutter test runs in debug mode on the host platform, so the
      // non-release branch applies: broader private LAN/loopback/link-local
      // hosts are accepted, public hosts are not.
      expect(isCleartextAllowedForCurrentBuild('10.0.2.2'), isTrue);
      expect(isCleartextAllowedForCurrentBuild('192.168.1.50'), isTrue);
      expect(isCleartextAllowedForCurrentBuild('172.16.0.5'), isTrue);
      expect(isCleartextAllowedForCurrentBuild('169.254.1.2'), isTrue);
      expect(isCleartextAllowedForCurrentBuild('localhost'), isTrue);
      expect(isCleartextAllowedForCurrentBuild('8.8.8.8'), isFalse);
      expect(isCleartextAllowedForCurrentBuild('example.com'), isFalse);
    });
  });

  test('SYS-SEC-003: a secure-storage failure is surfaced, never silent', () async {
    const channel =
        MethodChannel('plugins.it_nomads.com/flutter_secure_storage');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      throw PlatformException(code: 'keystore_unavailable');
    });

    secureStorageUnavailable = false;
    api.accessToken = 'secret-access-token';
    await saveConnection();

    expect(secureStorageUnavailable, isTrue,
        reason: 'the downgrade must be observable (HomeShell warning)');

    // Restore the success handler used by the rest of the suite.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      switch (call.method) {
        case 'read':
          return null;
        case 'readAll':
          return <String, String>{};
        default:
          return null;
      }
    });
    api.accessToken = null;
    secureStorageUnavailable = false;
  });

  group('offline catalog (SYS-MOB-004 / SYS-PERF-011)', () {
    test('onlyActive excludes draft/archived rows from POS consumers', () async {
      await api.cacheCatalog([
        Product.fromJson(_product(id: 'active-1', barcode: 'B-1')),
        Product.fromJson(_product(id: 'draft-1', status: 'draft', barcode: 'B-2')),
        Product.fromJson(
            _product(id: 'archived-1', status: 'archived', barcode: 'B-3')),
      ]);

      final all = await api.loadCachedCatalog();
      expect(all.map((p) => p.id), ['active-1', 'draft-1', 'archived-1']);

      final sellable = await api.loadCachedCatalog(onlyActive: true);
      expect(sellable.map((p) => p.id), ['active-1']);

      // Barcode lookup for a draft item finds nothing sellable.
      final byBarcode =
          await api.loadCachedCatalog(query: 'B-2', onlyActive: true);
      expect(byBarcode, isEmpty);
    });

    test('an unchanged browse page does not rewrite the cache (PERF-011)',
        () async {
      api.client = MockClient((request) async {
        return http.Response(
          jsonEncode({
            'data': [_product(id: 'p-1')],
            'meta': {'total': 1},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      await api.getProductsPage();
      final firstStamp = await api.cachedCatalogSavedAt();
      expect(firstStamp, isNotNull);

      await Future<void>.delayed(const Duration(milliseconds: 10));
      // Same page, no union change -> no persisted write, same timestamp.
      await api.getProductsPage();
      expect(await api.cachedCatalogSavedAt(), firstStamp);
    });

    test('a changed page (new product) rewrites the cache', () async {
      await api.cacheCatalog([Product.fromJson(_product(id: 'p-1'))]);
      final before = await api.cachedCatalogSavedAt();

      api.client = MockClient((request) async {
        return http.Response(
          jsonEncode({
            'data': [_product(id: 'p-1'), _product(id: 'p-2')],
            'meta': {'total': 2},
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      await Future<void>.delayed(const Duration(milliseconds: 10));
      await api.getProductsPage();
      final after = await api.cachedCatalogSavedAt();
      expect(after, isNotNull);
      expect(after!.isAfter(before!), isTrue);
      expect((await api.loadCachedCatalog()).map((p) => p.id), ['p-1', 'p-2']);
    });
  });
}
