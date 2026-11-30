import { afterEach, describe, expect, it, vi } from 'vitest';

// C4 review fix: the expectations assume NEXT_PUBLIC_S3_ENDPOINT is unset
// (default storage.clothmarket.pk). Stub it explicitly so a global CI env
// exporting the variable cannot flip the assertions, and import AFTER the
// stub so the module-level IMAGE_HOST/IMAGE_PROTOCOL constants pick it up.
describe('image-host allowlist (cms-017)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('optimizes the default CDN host and localhost, rejects foreign hosts', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    vi.stubEnv('NEXT_PUBLIC_MEDIA_BASE_URL', undefined);
    const { isOptimizableImageUrl } = await import('./image-host');
    expect(isOptimizableImageUrl('https://storage.clothmarket.pk/clothmarket-dev/x.jpg')).toBe(true);
    expect(isOptimizableImageUrl('http://localhost:9000/bucket/k.jpg')).toBe(true);
    expect(isOptimizableImageUrl('https://img.other.example/p.jpg')).toBe(false);
    expect(isOptimizableImageUrl('not a url')).toBe(false);
  });

  it('honours a custom NEXT_PUBLIC_S3_ENDPOINT hostname', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', 'https://cdn.myco.dev');
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    const { isOptimizableImageUrl } = await import('./image-host');
    expect(isOptimizableImageUrl('https://cdn.myco.dev/b/x.jpg')).toBe(true);
    expect(isOptimizableImageUrl('https://storage.clothmarket.pk/x.jpg')).toBe(false);
  });

  it('allows local-media URLs on the API origin (SYS-PERF-010)', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', 'https://api.clothmarket.pk/api/v1');
    vi.stubEnv('NEXT_PUBLIC_MEDIA_BASE_URL', undefined);
    const { isOptimizableImageUrl, OPTIMIZABLE_IMAGE_ORIGINS } = await import('./image-host');
    expect(isOptimizableImageUrl('https://api.clothmarket.pk/uploads/x.jpg')).toBe(true);
    expect(
      OPTIMIZABLE_IMAGE_ORIGINS.some(
        (o) => o.hostname === 'api.clothmarket.pk' && o.protocol === 'https'
      )
    ).toBe(true);
  });

  it('allows an explicit media host via NEXT_PUBLIC_MEDIA_BASE_URL (SYS-PERF-010)', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    vi.stubEnv('NEXT_PUBLIC_MEDIA_BASE_URL', 'http://media.local:9000');
    const { isOptimizableImageUrl } = await import('./image-host');
    expect(isOptimizableImageUrl('http://media.local:9000/uploads/y.jpg')).toBe(true);
  });

  it('accepts only absolute http(s) URLs for og:image (AUD-C1-026)', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    vi.stubEnv('NEXT_PUBLIC_MEDIA_BASE_URL', undefined);
    const { isAbsoluteHttpUrl } = await import('./image-host');
    expect(isAbsoluteHttpUrl('https://storage.clothmarket.pk/b/x.jpg')).toBe(true);
    expect(isAbsoluteHttpUrl('http://localhost:9000/bucket/k.jpg')).toBe(true);
    // Merchant-entered relative paths must not reach og:image.
    expect(isAbsoluteHttpUrl('/uploads/x.jpg')).toBe(false);
    expect(isAbsoluteHttpUrl('uploads/x.jpg')).toBe(false);
    expect(isAbsoluteHttpUrl('storage.clothmarket.pk/x.jpg')).toBe(false);
    expect(isAbsoluteHttpUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isAbsoluteHttpUrl('')).toBe(false);
  });
});
