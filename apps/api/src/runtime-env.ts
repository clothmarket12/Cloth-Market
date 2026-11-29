// Production must never boot with a weak or fallback secret, or with dev auth enabled (F-01).
// DEV-001: also rejects template placeholders (REPLACE_WITH*, incl. the shipped .env.example
// value) and low-entropy values (<8 distinct characters), which no real random secret has
// (`openssl rand -hex 32` output has ~16 distinct symbols).
// Kept in its own file with no Nest imports so test scripts (scripts/unit.spec.ts,
// scripts/challenger.spec.ts) can exercise it without importing the AppModule graph,
// which used to evaluate production env guards at import time (qa-02).
const PLACEHOLDER_SECRET_RE = /^replace[ _-]?with/i;
const MIN_DISTINCT_SECRET_CHARS = 8;

const TTL_RE = /^\s*(\d+)\s*(s|m|h|d)?\s*$/i;

// Repo convention (app.module.ts): bare digits mean SECONDS ('900' -> '900s'),
// not milliseconds. Returns null for anything else (e.g. 'abc', '1 week').
export function parseTtlSeconds(raw: string): number | null {
  const m = TTL_RE.exec(raw);
  if (!m) return null;
  const mult = ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[(m[2] ?? 's').toLowerCase()] ?? 1;
  return Number(m[1]) * mult;
}

// SEC-011: single source of truth for the SMS gateway URL (SMS_GATEWAY_URL,
// with SMS_API_URL / SMS_WEBHOOK_URL as legacy aliases read by the old
// notification dispatch). Pure env helper so both validateRuntimeEnv and
// SmsGatewayService share it without importing Nest.
export function smsGatewayUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return (env.SMS_GATEWAY_URL || env.SMS_API_URL || env.SMS_WEBHOOK_URL || '').trim();
}

export function validateRuntimeEnv(env: NodeJS.ProcessEnv = process.env): void {
  const mode = env.NODE_ENV ?? 'production';
  if (mode !== 'development' && mode !== 'test') {
    const secret = env.JWT_SECRET ?? '';
    if (
      secret.length < 32 ||
      secret === 'dev-secret-change-me' ||
      secret === 'change-me-in-production' ||
      secret === 'change-me-in-production-must-be-at-least-32-bytes' ||
      secret.startsWith('change-me-') ||
      secret.startsWith('dev-secret-') ||
      PLACEHOLDER_SECRET_RE.test(secret) ||
      new Set(secret).size < MIN_DISTINCT_SECRET_CHARS
    ) {
      throw new Error(
        'JWT_SECRET is required and must be at least 32 characters of high-entropy random data in non-development environments (generate with: openssl rand -hex 32)'
      );
    }
    if (env.DEV_AUTH_ENABLED === 'true') {
      throw new Error('DEV_AUTH_ENABLED cannot be enabled when NODE_ENV is not development');
    }
    // PERF-002: an unset or malformed TRUST_PROXY silently collapses every
    // client behind a TLS-terminating proxy into one rate-limit bucket (the
    // strict 20/min tier then 429s the whole platform). Require an explicit
    // choice; 'false' is the documented direct-exposure mode (real socket IPs).
    if (env.TRUST_PROXY !== 'true' && env.TRUST_PROXY !== 'false') {
      throw new Error(
        'TRUST_PROXY must be explicitly set to "true" or "false" in non-development environments (PERF-002). ' +
          'Set TRUST_PROXY=true behind a TLS-terminating proxy so X-Forwarded-For is trusted; ' +
          'set TRUST_PROXY=false only when clients connect directly and their IPs are real.'
      );
    }
    // SEC-011: OTP/notification SMS must never silently no-op in production.
    // A configured gateway is required at boot unless the operator explicitly
    // opts out (SMS_REQUIRED=false: PIN-only deployments whose OTP requests
    // then fail with 502 SMS_SEND_FAILED until a gateway is configured).
    if (env.SMS_REQUIRED !== 'false' && !smsGatewayUrlFromEnv(env)) {
      throw new Error(
        'SMS_GATEWAY_URL (or SMS_API_URL / SMS_WEBHOOK_URL) is required in non-development environments — ' +
          'OTP delivery would silently fail (SEC-011). Set SMS_REQUIRED=false only for deployments that never send OTP SMS.'
      );
    }
    // adm-04: admin access tokens must not outlive regular tokens; reject
    // garbage TTL values at boot instead of failing at jwt.sign time.
    const regularTtl = parseTtlSeconds(env.JWT_EXPIRES_IN ?? '12h');
    if (regularTtl === null) {
      throw new Error('JWT_EXPIRES_IN must be a duration like 900, 15m or 1h');
    }
    const adminTtlRaw = env.JWT_ADMIN_EXPIRES_IN;
    if (adminTtlRaw !== undefined && adminTtlRaw.trim() !== '') {
      const adminTtl = parseTtlSeconds(adminTtlRaw);
      if (adminTtl === null) {
        throw new Error('JWT_ADMIN_EXPIRES_IN must be a duration like 900, 15m or 1h');
      }
      if (adminTtl > regularTtl) {
        throw new Error('JWT_ADMIN_EXPIRES_IN must be <= JWT_EXPIRES_IN (adm-04)');
      }
    }
  }
}
