// SYS2-SEC-001: carry the API's observability redaction standard across to
// the Flutter Sentry client. Mirrors apps/api/src/common/observability/
// json-log.ts (redactString / redactValue) and sentry.ts
// (redactErrorForTelemetry): email-shaped substrings and runs of 10+ digits
// (PK phone numbers are 10-12 digits) are masked in free-form text, and
// sensitive key names are replaced wholesale. Applied from main.dart via
// SentryFlutter.options.beforeSend so nothing leaves the device raw.
import 'package:sentry_flutter/sentry_flutter.dart';

/// Mask email/phone-shaped substrings inside a free-form string.
/// Exact counterpart of the API's redactString.
final RegExp _emailValueRe =
    RegExp(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}');
final RegExp _phoneValueRe = RegExp(r'\d{10,}');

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
/// extra, tags and breadcrumbs in place, then let the event through.
/// Returning the event is essential — a null return would drop the report.
SentryEvent redactSentryEvent(SentryEvent event) {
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

  return event;
}
