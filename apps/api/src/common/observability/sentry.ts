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
  return { initialized: true, module: mod };
}

/**
 * Ship an error to Sentry when the SDK is initialized; a silent no-op
 * otherwise (and if capture itself fails). Called from the ProblemFilter so
 * every 5xx the API answers is also reported. Never throws.
 */
export function captureError(err: unknown, fields?: Record<string, unknown>): void {
  if (!activeModule) return;
  try {
    activeModule.captureException(err, fields ? { extra: fields } : undefined);
  } catch {
    // Reporting must never disturb the response path.
  }
}
