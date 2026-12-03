// SYS2-SEC-001: carry the API's observability redaction standard across to
// the Flutter Sentry client. Mirrors apps/api/src/common/observability/
// json-log.ts (redactString / redactValue) and sentry.ts
// (redactErrorForTelemetry): email-shaped substrings and phone-shaped digit
// runs are masked in free-form text, and sensitive key names are replaced
// wholesale. Applied from main.dart via SentryFlutter.options.beforeSend so
// nothing leaves the device raw.
import 'package:sentry_flutter/sentry_flutter.dart';

/// Mask email/phone-shaped substrings inside a free-form string.
/// Exact counterpart of the API's redactString.
final RegExp _emailValueRe =
    RegExp(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}');
/// SYS5-MOB-008: mask only 10-12 digit runs (PK phone numbers) that are
/// bounded by non-digits. The old `\d{10,}` masked long non-PII digit runs
/// (epochs, order ids) and would partially mask the prefix of a longer run.
/// The lookarounds keep a 13+ digit run intact instead of mangling it.
final RegExp _phoneValueRe = RegExp(r'(?<!\d)\d{10,12}(?!\d)');

/// Field names whose values are masked wholesale (never sent). Mirrors the
/// API's SENSITIVE_KEY_RE (phone/recipient/token/secret/password/pin/otp/
/// authorization/body/email).
final RegExp _sensitiveKeyRe = RegExp(
  r'phone|recipient|token|secret|password|pin|otp|authorization|body|email',
  caseSensitive: false,
);

/// Mask email/phone-shaped substrings inside a free-form string.
String redactSensitiveString(String value) => value
    .replaceAll(_emailValueRe, '[REDACTED]')
    .replaceAll(_phoneValueRe, '[REDACTED]');

/// Recursively redact maps/lists: sensitive keys are replaced wholesale,
/// every other string value is scrubbed for emails / long digit runs.
dynamic redactSensitiveValue(dynamic value) {
  if (value is String) return redactSensitiveString(value);
  if (value is Map) {
    final out = <String, dynamic>{};
    value.forEach((key, v) {
      final name = key.toString();
      out[name] =
          _sensitiveKeyRe.hasMatch(name) ? '[REDACTED]' : redactSensitiveValue(v);
    });
    return out;
  }
  if (value is Iterable) {
    return value.map(redactSensitiveValue).toList();
  }
  return value;
}

/// Sentry `beforeSend` hook: scrub message, exception type/value/stack,
/// extra, tags, breadcrumbs and the user subtree in place, then let the
/// event through. Returning the event is essential — a null return would
/// drop the report.
SentryEvent redactSentryEvent(SentryEvent event) {
  // SYS5-MOB-008: event.user is PII by definition — replace every populated
  // identity field wholesale so nothing identifying leaves the device.
  final user = event.user;
  if (user != null) {
    if (user.id != null) user.id = '[REDACTED]';
    if (user.email != null) user.email = '[REDACTED]';
    if (user.username != null) user.username = '[REDACTED]';
    if (user.ipAddress != null) user.ipAddress = '[REDACTED]';
  }

  final message = event.message;
  if (message != null) {
    message.formatted = redactSensitiveString(message.formatted);
    final template = message.template;
    if (template != null) message.template = redactSensitiveString(template);
    final params = message.params;
    if (params != null) {
      message.params = [
        for (final p in params)
          p is String ? redactSensitiveString(p) : p,
      ];
    }
  }

  final exceptions = event.exceptions;
  if (exceptions != null) {
    for (final exception in exceptions) {
      final type = exception.type;
      if (type != null) exception.type = redactSensitiveString(type);
      final value = exception.value;
      if (value != null) exception.value = redactSensitiveString(value);
      final frames = exception.stackTrace?.frames;
      if (frames != null) {
        for (final frame in frames) {
          final fileName = frame.fileName;
          if (fileName != null) {
            frame.fileName = redactSensitiveString(fileName);
          }
          final absPath = frame.absPath;
          if (absPath != null) frame.absPath = redactSensitiveString(absPath);
          final function = frame.function;
          if (function != null) {
            frame.function = redactSensitiveString(function);
          }
          final contextLine = frame.contextLine;
          if (contextLine != null) {
            frame.contextLine = redactSensitiveString(contextLine);
          }
        }
      }
    }
  }

  // `extra` is marked @Deprecated in favour of contexts, but the brief and
  // the API counterpart both require scrubbing it; keep the field in use.
  // ignore: deprecated_member_use
  final extra = event.extra;
  if (extra != null) {
    final scrubbed = redactSensitiveValue(extra);
    if (scrubbed is Map<String, dynamic>) {
      // ignore: deprecated_member_use
      event.extra = scrubbed;
    }
  }

  final tags = event.tags;
  if (tags != null) {
    event.tags = {
      for (final entry in tags.entries)
        entry.key: redactSensitiveString(entry.value),
    };
  }

  final breadcrumbs = event.breadcrumbs;
  if (breadcrumbs != null) {
    for (final crumb in breadcrumbs) {
      final crumbMessage = crumb.message;
      if (crumbMessage != null) {
        crumb.message = redactSensitiveString(crumbMessage);
      }
      final data = crumb.data;
      if (data != null) {
        final scrubbed = redactSensitiveValue(data);
        if (scrubbed is Map<String, dynamic>) crumb.data = scrubbed;
      }
    }
  }

  // SYS4-MOB-005: scrub the request subtree (query string, headers, cookies,
  // url) so a future HTTP integration / captureFailedRequests cannot leak
  // phone numbers or auth tokens out of the device. Today the app uses the
  // plain http package with no Sentry request capture, but the redaction is
  // defense-in-depth: it costs nothing and closes the PII path before it can
  // be enabled.
  final request = event.request;
  if (request != null) {
    final url = request.url;
    if (url != null) request.url = redactSensitiveString(url);
    final queryString = request.queryString;
    if (queryString != null) {
      request.queryString = redactSensitiveString(queryString);
    }
    final cookies = request.cookies;
    if (cookies != null) request.cookies = redactSensitiveString(cookies);
    final fragment = request.fragment;
    if (fragment != null) request.fragment = redactSensitiveString(fragment);
    request.headers = {
      for (final entry in request.headers.entries)
        entry.key: redactSensitiveString(entry.value),
    };
  }

  // SYS4-MOB-005: audit the contexts map for free-form values. Typed context
  // objects (device/os/runtime/app) are not Maps/Lists/Strings and pass
  // through redactSensitiveValue unchanged; any unknown/free-form string or
  // nested map/list value is scrubbed.
  final contexts = event.contexts;
  for (final key in contexts.keys.toList()) {
    final value = contexts[key];
    if (value != null) contexts[key] = redactSensitiveValue(value);
  }

  return event;
}
