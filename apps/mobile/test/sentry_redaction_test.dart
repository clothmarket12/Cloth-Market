// SYS2-SEC-001: the mobile Sentry client must scrub PII exactly like the API's
// observability redaction (apps/api/src/common/observability/json-log.ts):
// emails and 10-12 digit phone-shaped runs are masked in free-form text,
// sensitive keys are replaced wholesale. This pins the beforeSend hook so a
// future refactor cannot silently ship a phone number or email to the Sentry
// project.
import 'package:flutter_test/flutter_test.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

import 'package:clothmarket_mobile/observability/redaction.dart';

void main() {
  test('redactSensitiveString masks emails and 10-12 digit phone runs', () {
    expect(
      redactSensitiveString('customer 03001234567 emailed ali.khan@shop.pk'),
      'customer [REDACTED] emailed [REDACTED]',
    );
    // Short numeric ids (order numbers, line counts) are not PII and survive.
    expect(redactSensitiveString('order 1234 line 2'), 'order 1234 line 2');
    // A 12-digit PK mobile with a + prefix masks the digits, keeps the +.
    expect(redactSensitiveString('call +923001234567 now'), 'call +[REDACTED] now');
    // SYS5-MOB-008: long non-PII digit runs (epochs, order ids) must not be
    // masked — a 13-digit ms epoch and a 14-digit order id stay intact
    // (previously the 10+ rule masked these and mangled longer runs).
    expect(
      redactSensitiveString('epoch 1764825600000 order 20261204123456'),
      'epoch 1764825600000 order 20261204123456',
    );
  });

  test('redactSensitiveValue masks sensitive keys at any depth', () {
    final redacted = redactSensitiveValue({
      'phone': '03001234567',
      'note': 'call 03001234567',
      'nested': {'email': 'a@b.com', 'ok': 1},
      'list': ['03001234567'],
    }) as Map<String, dynamic>;

    expect(redacted['phone'], '[REDACTED]');
    expect(redacted['note'], 'call [REDACTED]');
    expect((redacted['nested'] as Map)['email'], '[REDACTED]');
    expect((redacted['nested'] as Map)['ok'], 1);
    expect((redacted['list'] as List).first, '[REDACTED]');
  });

  test('redactSentryEvent scrubs message/exception/stack/extra/breadcrumbs', () {
    final frame = SentryStackFrame(
      fileName: 'handlers/03001234567.dart',
      function: 'chargeUser(ali@shop.pk)',
      contextLine: 'phone: 03001234567',
    );
    final event = SentryEvent(
      message: SentryMessage('failed for 03001234567 / ali@shop.pk'),
      exceptions: [
        SentryException(
          type: 'ApiException',
          value: 'INVALID_PAYMENT for 03001234567',
          stackTrace: SentryStackTrace(frames: [frame]),
        ),
      ],
      // ignore: deprecated_member_use
      extra: {
        'phone': '03001234567',
        'detail': 'order for ali@shop.pk',
      },
      tags: {'customer': '03001234567'},
      breadcrumbs: [
        Breadcrumb(
          message: 'http call for 03001234567',
          data: {'body': 'tokens', 'url': '/orders/03001234567'},
        ),
      ],
    );

    final returned = redactSentryEvent(event);

    expect(identical(returned, event), isTrue,
        reason: 'beforeSend must return the event, never null');

    expect(event.message!.formatted, 'failed for [REDACTED] / [REDACTED]');
    expect(event.exceptions!.single.value, 'INVALID_PAYMENT for [REDACTED]');
    expect(event.exceptions!.single.stackTrace!.frames.single.fileName,
        'handlers/[REDACTED].dart');
    expect(event.exceptions!.single.stackTrace!.frames.single.function,
        'chargeUser([REDACTED])');
    expect(event.exceptions!.single.stackTrace!.frames.single.contextLine,
        'phone: [REDACTED]');
    // ignore: deprecated_member_use
    expect(event.extra!['phone'], '[REDACTED]');
    // ignore: deprecated_member_use
    expect(event.extra!['detail'], 'order for [REDACTED]');
    expect(event.tags!['customer'], '[REDACTED]');
    expect(event.breadcrumbs!.single.message, 'http call for [REDACTED]');
    // A sensitive breadcrumb KEY is masked wholesale; other values are scrubbed.
    expect(event.breadcrumbs!.single.data!['body'], '[REDACTED]');
    expect(event.breadcrumbs!.single.data!['url'], '/orders/[REDACTED]');
  });

  test('SYS5-MOB-008: redactSentryEvent scrubs event.user identity fields', () {
    final event = SentryEvent(
      message: SentryMessage('login failed'),
      user: SentryUser(
        id: 'user-123',
        email: 'ali.khan@shop.pk',
        username: 'ali.khan',
        ipAddress: '203.0.113.7',
      ),
    );

    redactSentryEvent(event);

    expect(event.user!.id, '[REDACTED]');
    expect(event.user!.email, '[REDACTED]');
    expect(event.user!.username, '[REDACTED]');
    expect(event.user!.ipAddress, '[REDACTED]');
    // A null user stays null (no crash on events without a user).
    final noUser = SentryEvent(message: SentryMessage('x'));
    redactSentryEvent(noUser);
    expect(noUser.user, isNull);
  });

  test('SYS4-MOB-005: redactSentryEvent scrubs the request subtree and contexts', () {
    final event = SentryEvent(
      message: SentryMessage('request failed'),
      request: SentryRequest(
        url: 'https://api.example.com/orders/03001234567?phone=03001234567',
        method: 'POST',
        queryString: 'phone=03001234567',
        cookies: 'session=03001234567',
        fragment: '03001234567',
        headers: {'Authorization': 'Bearer 03001234567'},
      ),
    );
    // Free-form / unknown context values are scrubbed; a typed device context
    // object is left alone.
    event.contexts['custom'] = {'phone': '03001234567'};
    event.contexts['freeString'] = 'call 03001234567';

    redactSentryEvent(event);

    final request = event.request!;
    expect(request.url, 'https://api.example.com/orders/[REDACTED]?phone=[REDACTED]');
    expect(request.queryString, 'phone=[REDACTED]');
    expect(request.cookies, 'session=[REDACTED]');
    expect(request.fragment, '[REDACTED]');
    expect(request.headers['Authorization'], 'Bearer [REDACTED]');
    expect((event.contexts['custom'] as Map)['phone'], '[REDACTED]');
    expect(event.contexts['freeString'], 'call [REDACTED]');
  });
}
