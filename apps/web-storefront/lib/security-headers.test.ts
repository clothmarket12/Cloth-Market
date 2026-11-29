import { afterEach, describe, expect, it, vi } from 'vitest';

// cms-011: dynamic import AFTER stubbing env so the module-level IMG_ORIGIN /
// API_ORIGIN constants pick up the stub (mirrors image-host.test.ts).
describe('security headers (cms-011)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('emits the five baseline headers with a catch-all source', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    const { securityHeaders } = await import('./security-headers');
    const rules = securityHeaders();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe('/:path*');
    const byKey = Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
    expect(byKey['X-Content-Type-Options']).toBe('nosniff');
    expect(byKey['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(byKey['X-Frame-Options']).toBe('DENY');
    expect(byKey['Strict-Transport-Security']).toContain('max-age=63072000');
    expect(byKey['Strict-Transport-Security']).toContain('includeSubDomains');
    const csp = byKey['Content-Security-Policy-Report-Only'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).toContain('img-src');
    expect(csp).toContain('https://storage.clothmarket.pk');
    expect(csp).toContain('connect-src');
    expect(csp).toContain('http://localhost:3000');
  });

  it('uses a custom S3 host in img-src', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', 'https://cdn.myco.dev');
    const { securityHeaders } = await import('./security-headers');
    const csp = securityHeaders()[0].headers.find(
      (h) => h.key === 'Content-Security-Policy-Report-Only'
    )!.value;
    expect(csp).toContain('https://cdn.myco.dev');
    expect(csp).not.toContain('storage.clothmarket.pk');
  });

  it('adds unsafe-eval to script-src in development only', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const { securityHeaders } = await import('./security-headers');
    const devCsp = securityHeaders()[0].headers.find(
      (h) => h.key === 'Content-Security-Policy-Report-Only'
    )!.value;
    expect(devCsp).toContain("'unsafe-eval'");
    vi.stubEnv('NODE_ENV', 'production');
    const prodCsp = securityHeaders()[0].headers.find(
      (h) => h.key === 'Content-Security-Policy-Report-Only'
    )!.value;
    expect(prodCsp).not.toContain("'unsafe-eval'");
  });
});
