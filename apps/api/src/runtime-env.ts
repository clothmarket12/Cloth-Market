// Production must never boot with a weak or fallback secret, or with dev auth enabled (F-01).
// DEV-001: also rejects template placeholders (REPLACE_WITH*, incl. the shipped .env.example
// value) and low-entropy values (<8 distinct characters), which no real random secret has
// (`openssl rand -hex 32` output has ~16 distinct symbols).
// Kept in its own file with no Nest imports so test scripts (scripts/unit.spec.ts,
// scripts/challenger.spec.ts) can exercise it without importing the AppModule graph,
// which used to evaluate production env guards at import time (qa-02).
const PLACEHOLDER_SECRET_RE = /^replace[ _-]?with/i;
const MIN_DISTINCT_SECRET_CHARS = 8;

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
  }
}
