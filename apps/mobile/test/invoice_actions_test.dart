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
