// DEV-014 (6.25): env-gated Sentry error reporting for the API.
//
// Inert without configuration: when SENTRY_DSN is unset the SDK is never
// required and never initialized, so the default path adds zero runtime cost
// and no behavior change. The SDK module is lazily required so production
// processes without a DSN do not even pay the import cost.
//
// Alert configuration (error-rate/severity rules) is an ops runbook step in
// the Sentry UI — there is no in-repo Sentry account, and that part requires
// a human (6.25 recommendedDecision).

import type * as SentryModule from '@sentry/node';
import { logJson, redactString, redactValue } from './json-log';

export interface SentryInitResult {
  initialized: boolean;
  module?: typeof SentryModule;
}

// The lazily-loaded SDK module once initSentry has succeeded; undefined
// until then. captureError checks it so the response path never imports or
// touches the SDK when no DSN is configured.
let activeModule: typeof SentryModule | undefined;

/** Parse SENTRY_TRACES_SAMPLE_RATE (0..1); invalid/missing values fall back to 0.1. */
export function parseTracesSampleRate(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0.1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return 0.1;
  return n;
}

/**
 * Initialize Sentry only when a DSN is configured. `sentryModule` is an
 * injection seam for unit tests; production callers use the lazy require.
 */
export function initSentry(
  env: NodeJS.ProcessEnv = process.env,
  sentryModule?: typeof SentryModule
): SentryInitResult {
  const dsn = env.SENTRY_DSN;
  if (!dsn || dsn.trim() === '') return { initialized: false };
  const mod = sentryModule ?? (require('@sentry/node') as typeof SentryModule);
  mod.init({
    dsn: dsn.trim(),
    environment: env.NODE_ENV ?? 'development',
    tracesSampleRate: parseTracesSampleRate(env.SENTRY_TRACES_SAMPLE_RATE)
  });
  activeModule = mod;
  // SYS2-TST-007: make the telemetry init observable. captureError() is a
  // silent no-op while the SDK is uninitialized, so CI could not tell a live
  // Sentry wiring from a regression that removed initSentry(). The live-boot
  // check greps this structured boot line (`"sentry":"initialized"`).
  logJson('info', 'boot', { event: 'boot', sentry: 'initialized' });
  return { initialized: true, module: mod };
}

/**
 * SYS-TST-006: scrub an error before it crosses the Sentry boundary. A copy
 * is returned so the caller's error object (later logged via logJson) keeps
 * its original message; the message and stack are passed through the shared
 * value-level redaction (emails / long digit runs) and any own enumerable
 * properties are key/value redacted like json-log.
 */
export function redactErrorForTelemetry(err: unknown): unknown {
  if (!(err instanceof Error)) return redactValue(err);
  const copy = new Error(redactString(err.message));
  copy.name = err.name;
  if (err.stack) copy.stack = redactString(err.stack);
  for (const key of Object.keys(err)) {
    const value = (err as unknown as Record<string, unknown>)[key];
    (copy as unknown as Record<string, unknown>)[key] =
      /phone|recipient|token|secret|password|pin|otp|authorization|body|email/i.test(key)
        ? '[REDACTED]'
        : redactValue(value);
  }
  return copy;
}

/**
 * Ship an error to Sentry when the SDK is initialized; a silent no-op
 * otherwise (and if capture itself fails). Called from the ProblemFilter so
 * every 5xx the API answers is also reported. Never throws.
 *
 * SYS-TST-006: both the exception (message/stack) and the caller-supplied
 * `extra` fields are scrubbed with the same redaction rules json-log applies,
 * so PII interpolated into an error cannot exfiltrate to Sentry.
 */
export function captureError(err: unknown, fields?: Record<string, unknown>): void {
  if (!activeModule) return;
  try {
    const safeFields = fields ? (redactValue(fields) as Record<string, unknown>) : undefined;
    activeModule.captureException(redactErrorForTelemetry(err), safeFields ? { extra: safeFields } : undefined);
  } catch {
    // Reporting must never disturb the response path.
  }
}

/**
 * SYS4-OPS-001: ship a background/non-HTTP failure to Sentry and the
 * structured log. Background workers (outbox, webhooks, schedulers) run
 * detached from any request, so they cannot rely on the ProblemFilter's
 * captureError call. Emits one redacted JSON log line (so PII scrubbing
 * applies uniformly) and forwards the error to Sentry when initialized — a
 * silent no-op without a DSN. Never throws.
 */
export function captureBackgroundError(err: unknown, context?: Record<string, unknown>): void {
  const message = err instanceof Error ? err.message : String(err);
  logJson('error', 'background-error', { error: message, ...context });
  captureError(err, context);
}
