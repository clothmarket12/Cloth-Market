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
    const { isOptimizableImageUrl } = await import('./image-host');
    expect(isOptimizableImageUrl('https://storage.clothmarket.pk/clothmarket-dev/x.jpg')).toBe(true);
    expect(isOptimizableImageUrl('http://localhost:9000/bucket/k.jpg')).toBe(true);
    expect(isOptimizableImageUrl('https://img.other.example/p.jpg')).toBe(false);
    expect(isOptimizableImageUrl('not a url')).toBe(false);
  });

  it('honours a custom NEXT_PUBLIC_S3_ENDPOINT hostname', async () => {
    vi.stubEnv('NEXT_PUBLIC_S3_ENDPOINT', 'https://cdn.myco.dev');
    const { isOptimizableImageUrl } = await import('./image-host');
    expect(isOptimizableImageUrl('https://cdn.myco.dev/b/x.jpg')).toBe(true);
    expect(isOptimizableImageUrl('https://storage.clothmarket.pk/x.jpg')).toBe(false);
  });
});
