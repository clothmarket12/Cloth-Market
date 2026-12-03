import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';
import 'package:clothmarket_mobile/main.dart';
import 'package:clothmarket_mobile/models.dart';
import 'package:clothmarket_mobile/offline_queue.dart';
import 'package:clothmarket_mobile/screens/email_code_page.dart';

import 'localized_app.dart';

void main() {
  testWidgets('app boots to the simplified login screen (FR-AUTH-LOGIN)', (WidgetTester tester) async {
    await tester.pumpWidget(const ClothMarketApp());
    expect(find.text('ClothHub POS'), findsOneWidget);
    expect(find.text('Login'), findsOneWidget);
    expect(find.text('Remember me'), findsOneWidget);
    expect(find.text('Forgot password?'), findsOneWidget);
    expect(find.text('Create account'), findsOneWidget);
  });

  test('PendingSale preserves tenantId, unitPricePaisa, status, and lastError (F-04)', () {
    final sale = PendingSale(
      id: 'idem-1',
      tenantId: '11111111-1111-4111-8111-111111111111',
      deviceId: 'flutter-pos-device',
      items: [
        {
          'variantId': 'v-1',
          'sku': 'SKU-1',
          'name': 'Kameez',
          'qty': 2,
          'unitPricePaisa': 150000,
        },
      ],
      payments: [
        {'method': 'cash', 'amountPaisa': 351000},
      ],
      createdAt: '2026-01-01T00:00:00Z',
      status: 'failed',
      lastError: 'ApiException(409): STOCK_INSUFFICIENT',
    );
    final roundTrip = PendingSale.fromJson(sale.toJson());
    expect(roundTrip.id, 'idem-1');
    expect(roundTrip.tenantId, '11111111-1111-4111-8111-111111111111');
    expect(roundTrip.items.first['unitPricePaisa'], 150000);
    expect(roundTrip.status, 'failed');
    expect(roundTrip.lastError, contains('STOCK_INSUFFICIENT'));
  });

  test('CartLine applies 17% GST on std taxClass and 0% on textile/zero (F-03)', () {
    final stdLine = CartLine(
      productId: 'p1',
      variantId: 'v1',
      name: 'P1',
      sku: 'S1',
      qty: 1,
      unitPricePaisa: 100000,
      taxClass: 'std',
    );
    final zeroLine = CartLine(
      productId: 'p1',
      variantId: 'v1',
      name: 'P2',
      sku: 'S1',
      qty: 1,
      unitPricePaisa: 100000,
      taxClass: 'zero',
    );
    expect(stdLine.taxPaisa, 17000);
    expect(zeroLine.taxPaisa, 0);
  });

  test('CartLine preserves maxStock and Order parses codFlag (H-14, H-15)', () {
    final line = CartLine(
      productId: 'p-stock',
      variantId: 'v-stock',
      name: 'Kurta',
      sku: 'KUR-1',
      qty: 1,
      unitPricePaisa: 250000,
      maxStock: 4,
    );
    expect(line.maxStock, 4);

    final order = Order.fromJson({
      'id': 'ord-1',
      'number': 'ORD-2026-000099',
      'status': 'shipped',
      'totalPaisa': 250000,
      'paidPaisa': 0,
      'codFlag': true,
      'source': 'storefront',
    });
    expect(order.codFlag, isTrue);
  });

  group('SYS5-MOB auth/origin hardening', () {
    test('SYS5-MOB-001: the build-time default origin is production, not a tunnel', () {
      expect(ApiClient.defaultApiBaseUrl, 'https://api.clothhub.pk/api/v1');
      expect(ApiClient.defaultApiBaseUrl, isNot(contains('trycloudflare')));
    });

    test('SYS5-MOB-002: a fresh client carries no hardcoded owner identity', () {
      final client = ApiClient();
      expect(client.tenantId, isEmpty);
      expect(client.userId, isEmpty);
      expect(client.role, isEmpty);
      // No token and no identity -> no dev headers are invented, even in
      // debug builds.
      final headers = client.headersFor();
      expect(headers.containsKey('X-Dev-Tenant-Id'), isFalse);
      expect(headers.containsKey('X-Dev-User-Id'), isFalse);
      expect(headers.containsKey('X-Dev-Role'), isFalse);
      // A token switches to Bearer auth.
      client.accessToken = 'tok-1';
      final auth = client.headersFor();
      expect(auth['Authorization'], 'Bearer tok-1');
      expect(auth.containsKey('X-Dev-Role'), isFalse);
    });

    testWidgets(
        'SYS5-MOB-002: a login verify without role is an error state, never owner',
        (WidgetTester tester) async {
      api.role = '';
      api.tenantId = '';
      api.accessToken = null;
      api.client = MockClient((request) async {
        return http.Response(
            jsonEncode({
              'access_token': 'access-1',
              'refresh_token': 'refresh-1',
              'user': {'id': 'u-9', 'phone': '+923001234567'},
            }),
            200,
            headers: {'content-type': 'application/json'});
      });
      await tester.pumpWidget(localizedApp(EmailCodePage(
        challengeId: 'ch-1',
        emailMasked: 's***@shop.pk',
        rememberMe: true,
        identifier: '+923001234567',
      )));
      await tester.tap(find.text('Verify & Sign In'));
      await tester.pumpAndSettle();
      expect(find.text('Login failed — check your details and try again.'),
          findsOneWidget);
      // The missing identity did NOT silently fall back to a hardcoded owner.
      expect(api.role, isEmpty);
      expect(api.accessToken, isNull);
      expect(api.tenantId, isEmpty);
      api.client = null;
    });

    test(
        'SYS5-MOB-007: saveConnection stops persisting the base URL and load purges the stale key',
        () async {
      // saveConnection must NOT write a base URL anywhere.
      SharedPreferences.setMockInitialValues({});
      api.baseUrl = 'http://10.0.2.2:3000/api/v1';
      api.tenantId = 'tenant-1';
      api.userId = 'user-1';
      api.role = 'cashier';
      api.accessToken = null;
      api.refreshToken = null;
      await saveConnection();
      var prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('apiBaseUrl'), isNull);

      // loadSavedConnection purges a stale key left by older builds and
      // restores the build-time default.
      SharedPreferences.setMockInitialValues({
        'apiBaseUrl': 'http://evil.example.com/api/v1',
        'apiTenantId': 'tenant-1',
      });
      api.baseUrl = 'http://10.0.2.2:3000/api/v1';
      await loadSavedConnection();
      prefs = await SharedPreferences.getInstance();
      expect(api.baseUrl, ApiClient.defaultApiBaseUrl);
      expect(api.tenantId, 'tenant-1');
      expect(prefs.getString('apiBaseUrl'), isNull);
    });
  });
}
