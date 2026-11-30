// DEV-011 (6.23): one JSON line per log event to stdout —
// { timestamp, level, msg, requestId, tenantId, ...fields } — so log
// collectors can index structured fields without parsing prose. requestId
// comes from the request-id middleware's AsyncLocalStorage; tenantId from
// the tenant middleware's context when the request is scoped. Reuses the
// 6.24 redaction principle: sensitive fields (phones, tokens, OTP codes,
// bodies) are masked before the line is emitted.

import { getRequestId } from './request-id.middleware';
import { getTenantContext } from '../tenant/tenant-context';

// Field names matching these patterns are masked ('[REDACTED]'). Covers the
// PII the API touches: phones/recipients, tokens/secrets, PINs, OTP codes,
// authorization headers and free-form bodies (6.24's notification-body rule
// generalized to the JSON logger).
const SENSITIVE_KEY_RE = /phone|recipient|token|secret|password|pin|otp|authorization|body|email/i;

export type LogLevel = 'info' | 'warn' | 'error';

// SYS-TST-007: value-level scrub. Key-based masking misses PII interpolated
// into free-form strings (exception messages, stack traces, detail). Mask
// email shapes and 10+ digit runs (PK phone numbers are 10-12 digits) before
// emission. Kept to two cheap global regexes so the hot log path stays cheap.
const EMAIL_VALUE_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_VALUE_RE = /\d{10,}/g;

/** Mask email/phone-shaped substrings inside a free-form string. */
export function redactString(value: string): string {
  return value.replace(EMAIL_VALUE_RE, '[REDACTED]').replace(PHONE_VALUE_RE, '[REDACTED]');
}

// AUD-C1-056: recursive redaction — masking only top-level keys let nested
// structures (e.g. { user: { phone } }) leak through. Walk objects and arrays
// and mask any matching key at any depth. SYS-TST-007: string VALUES are also
// scrubbed (emails / long digit runs), not just sensitive KEYS.
export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(redactValue);
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redactValue(v);
  }
  return out;
}

function redactFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  return redactValue(fields ?? {}) as Record<string, unknown>;
}

/** Emit one JSON line to stdout. Never throws — logging must not break the caller. */
export function logJson(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
  const ctx = getTenantContext();
  const line: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    msg,
    requestId: getRequestId() ?? null,
    tenantId: ctx?.tenantId ?? null
  };
  if (fields) Object.assign(line, redactFields(fields));
  try {
    process.stdout.write(JSON.stringify(line) + '\n');
  } catch {
    // Last-resort: the JSON formatter itself must never take the process down.
  }
}
