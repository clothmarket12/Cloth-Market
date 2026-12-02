import { afterEach, describe, expect, it, vi } from 'vitest';

// cms-011: dynamic import AFTER stubbing env so the module-level IMG_ORIGIN /
// API_ORIGIN constants pick up the stub (mirrors image-host.test.ts).
describe('security headers (cms-011)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('emits the baseline headers with a catch-all source', async () => {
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

  it('delivers CSP reports to the same-origin collector (AUD-C1-021)', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    const { securityHeaders, CSP_REPORT_PATH } = await import('./security-headers');
    expect(CSP_REPORT_PATH).toBe('/api/csp-report');
    const byKey = Object.fromEntries(
      securityHeaders()[0].headers.map((h) => [h.key, h.value])
    );
    // CSP3 group for Chromium…
    expect(byKey['Reporting-Endpoints']).toBe('csp="/api/csp-report"');
    const csp = byKey['Content-Security-Policy-Report-Only'];
    expect(csp).toContain('report-to csp');
    // …and the universally supported legacy endpoint for other engines.
    expect(csp).toContain('report-uri /api/csp-report');
    // Report-Only must remain the shipping mode (ISR/static contract).
    expect(byKey['Content-Security-Policy']).toBeUndefined();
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

  it('img-src is a superset of the optimizer allowlist (SYS3-SEC-006)', async () => {
    // Exercise the drift the finding flagged: an API origin and a separate
    // media host are optimizable but were previously absent from img-src.
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', 'https://cdn.myco.dev');
    vi.stubEnv('NEXT_PUBLIC_API_BASE', 'https://api.clothmarket.pk/api/v1');
    vi.stubEnv('NEXT_PUBLIC_MEDIA_BASE_URL', 'https://media.clothmarket.pk');
    const { OPTIMIZABLE_IMAGE_ORIGINS } = await import('./image-host');
    const { securityHeaders } = await import('./security-headers');
    const csp = securityHeaders()[0].headers.find(
      (h) => h.key === 'Content-Security-Policy-Report-Only'
    )!.value;
    const imgSrc = /img-src\s+([^;]+)/.exec(csp)?.[1] ?? '';
    const hostSet = new Set(imgSrc.split(/\s+/).filter((s) => s && !s.startsWith("'")));
    expect(OPTIMIZABLE_IMAGE_ORIGINS.length).toBeGreaterThanOrEqual(4);
    for (const origin of OPTIMIZABLE_IMAGE_ORIGINS) {
      expect(hostSet.has(`${origin.protocol}://${origin.hostname}`)).toBe(true);
    }
  });
});
