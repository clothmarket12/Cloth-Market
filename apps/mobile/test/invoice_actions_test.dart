// mob-25: unit tests for the invoice PDF download and void API surface
// (getBytes + voidInvoice), using a mocked http.Client exactly like
// pos_screen_test.dart.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:clothmarket_mobile/api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api.tenantId = '11111111-1111-4111-8111-111111111111';
    api.userId = '00000000-0000-4000-8000-000000000002';
    api.accessToken = null;
    api.refreshToken = null;
    api.onSessionExpired = null;
  });

  tearDown(() {
    api.onSessionExpired = null;
    api.accessToken = null;
    api.refreshToken = null;
  });

  test('getBytes attaches dev auth headers and returns PDF bytes', () async {
    final pdf = List<int>.generate(16, (i) => i);
    api.client = MockClient((request) async {
      expect(request.url.path, '/api/v1/invoices/INV-2026-00001/pdf');
      expect(request.url.queryParameters['format'], 'a4');
      expect(request.headers['x-dev-tenant-id'],
          '11111111-1111-4111-8111-111111111111');
      expect(request.headers['x-dev-user-id'],
          '00000000-0000-4000-8000-000000000002');
      return http.Response.bytes(pdf, 200,
          headers: {'content-type': 'application/pdf'});
    });
    final bytes =
        await api.getBytes('/invoices/INV-2026-00001/pdf?format=a4');
    expect(bytes, pdf);
  });

  test('getBytes surfaces the server code/message as ApiException', () async {
    api.client = MockClient((request) async => http.Response(
        jsonEncode(
            {'code': 'INVOICE_NOT_FOUND', 'message': 'Invoice not found'}),
        404,
        headers: {'content-type': 'application/json'}));
    await expectLater(
      api.getBytes('/invoices/NOPE/pdf?format=a4'),
      throwsA(isA<ApiException>()
          .having((e) => e.code, 'code', 'INVOICE_NOT_FOUND')
          .having((e) => e.statusCode, 'statusCode', 404)
          .having((e) => e.message, 'message', 'Invoice not found')),
    );
  });

  test('getBytes notifies onSessionExpired when a hard 401 refresh fails',
      () async {
    // AUD-C1-027: unlike get()/post(), getBytes used to fall straight through
    // to the 401 throw after a definitively failed refresh, so the dead
    // session never triggered the mob-15 bounce-to-login.
    api.accessToken = 'expired-access-token';
    api.refreshToken = 'expired-refresh-token';
    var fired = 0;
    api.onSessionExpired = () => fired += 1;
    api.client = MockClient((request) async => http.Response(
        jsonEncode({'message': 'Invalid or expired token'}), 401,
        headers: {'content-type': 'application/json'}));

    await expectLater(
      api.getBytes('/invoices/INV-2026-00001/pdf?format=a4'),
      throwsA(isA<ApiException>()
          .having((e) => e.statusCode, 'statusCode', 401)),
    );

    expect(fired, 1);
    // The failed refresh cleared the dead tokens (as before).
    expect(api.accessToken, isNull);
    expect(api.refreshToken, isNull);
  });

  test('getBytes does NOT notify onSessionExpired when no session existed',
      () async {
    // Dev-mode / business 401 (no saved session) must not redirect to login.
    var fired = 0;
    api.onSessionExpired = () => fired += 1;
    api.client = MockClient((request) async => http.Response(
        jsonEncode({'code': 'FORBIDDEN', 'message': 'nope'}), 401,
        headers: {'content-type': 'application/json'}));

    await expectLater(
      api.getBytes('/invoices/INV-2026-00001/pdf?format=a4'),
      throwsA(isA<ApiException>()),
    );
    expect(fired, 0);
  });

  test('getBytes rotates a stale token and does not notify when refresh works',
      () async {
    api.accessToken = 'expired-access-token';
    api.refreshToken = 'valid-refresh-token';
    var fired = 0;
    api.onSessionExpired = () => fired += 1;
    final pdf = List<int>.generate(8, (i) => i);
    api.client = MockClient((request) async {
      if (request.url.path.endsWith('/auth/refresh')) {
        return http.Response(
            jsonEncode({
              'access_token': 'rotated-access',
              'refresh_token': 'rotated-refresh',
              'user': {'id': 'u-1', 'role': 'owner'},
            }),
            200,
            headers: {'content-type': 'application/json'});
      }
      if (request.headers['Authorization'] == 'Bearer rotated-access') {
        return http.Response.bytes(pdf, 200,
            headers: {'content-type': 'application/pdf'});
      }
      return http.Response('{"message":"Invalid or expired token"}', 401,
          headers: {'content-type': 'application/json'});
    });

    final bytes = await api.getBytes('/invoices/INV-2026-00001/pdf?format=a4');
    expect(bytes, pdf);
    expect(fired, 0);
    expect(api.accessToken, 'rotated-access');
  });

  test('voidInvoice posts reason, elevation token and idempotency key',
      () async {
    api.client = MockClient((request) async {
      expect(request.method, 'POST');
      expect(request.url.path, '/api/v1/invoices/INV-2026-00001/void');
      expect(request.headers['x-elevation-token'], 'tok-void-1');
      expect(request.headers['idempotency-key'], 'k-stable-1');
      expect(jsonDecode(request.body), {'reason': 'Counter void'});
      return http.Response(
          jsonEncode(
              {'id': 'i-1', 'number': 'INV-2026-00001', 'voided': true}),
          200,
          headers: {'content-type': 'application/json'});
    });
    final res = await api.voidInvoice(
      invoiceId: 'INV-2026-00001',
      reason: 'Counter void',
      elevationToken: 'tok-void-1',
      idempotencyKey: 'k-stable-1',
    );
    expect((res as Map)['voided'], true);
  });
}
