import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// SYS-SF-004 / SYS-UX-018: the sitemap must enumerate product URLs (bounded,
// per-shop fail-closed) with en/ur alternates and a PKT-day lastmod.

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('app/sitemap product coverage (SYS-SF-004)', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('emits /s/<slug>/p/<id> product URLs with en/ur alternates and a PKT lastmod', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/marketplace/shops')) return json([{ slug: 'shop-a' }]);
      if (url.includes('/s/shop-a/products')) {
        return json({ data: [{ id: 'prod-1' }, { id: 'prod-2' }], meta: { total: 2 } });
      }
      return json({}, 404);
    });
    const { default: sitemap } = await import('../app/sitemap');
    const { SITE_URL } = await import('./seo');

    const entries = await sitemap();

    const product = entries.find((e) => e.url === `${SITE_URL}/en/s/shop-a/p/prod-1`);
    expect(product).toBeDefined();
    expect(product!.alternates?.languages).toEqual({
      en: `${SITE_URL}/en/s/shop-a/p/prod-1`,
      ur: `${SITE_URL}/ur/s/shop-a/p/prod-1`
    });
    // PKT calendar-day lastmod (W3C date), not a per-request timestamp.
    expect(product!.lastModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(entries.some((e) => e.url === `${SITE_URL}/en/s/shop-a/p/prod-2`)).toBe(true);
    // The shop URL is still present.
    expect(entries.some((e) => e.url === `${SITE_URL}/en/s/shop-a`)).toBe(true);
  });

  it('caps the per-shop catalog page at page_size=100 (bounded)', async () => {
    const productUrls: string[] = [];
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/marketplace/shops')) return json([{ slug: 'shop-a' }]);
      if (url.includes('/s/shop-a/products')) {
        productUrls.push(url);
        return json({ data: [{ id: 'p1' }], meta: { total: 1 } });
      }
      return json({}, 404);
    });
    const { default: sitemap } = await import('../app/sitemap');
    await sitemap();
    expect(productUrls).toHaveLength(1);
    expect(productUrls[0]).toContain('page=1');
    expect(productUrls[0]).toContain('page_size=100');
  });

  it('skips only the failed shop catalog instead of failing the sitemap', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/marketplace/shops')) return json([{ slug: 'good' }, { slug: 'broken' }]);
      if (url.includes('/s/good/products')) return json({ data: [{ id: 'ok-1' }] });
      if (url.includes('/s/broken/products')) throw new Error('network down');
      return json({}, 404);
    });
    const { default: sitemap } = await import('../app/sitemap');
    const { SITE_URL } = await import('./seo');

    const entries = await sitemap();
    expect(entries.some((e) => e.url === `${SITE_URL}/en/s/good/p/ok-1`)).toBe(true);
    // The broken shop still gets its shop URL, just no products.
    expect(entries.some((e) => e.url === `${SITE_URL}/en/s/broken`)).toBe(true);
    expect(entries.some((e) => e.url.includes('/s/broken/p/'))).toBe(false);
  });

  it('bounds API fan-out to one product fetch per shop with a global ceiling', async () => {
    const shops = Array.from({ length: 260 }, (_, i) => ({ slug: `shop-${i}` }));
    let productFetches = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/marketplace/shops')) return json(shops);
      if (url.includes('/products')) {
        productFetches += 1;
        return json({ data: [{ id: 'p1' }] });
      }
      return json({}, 404);
    });
    const { default: sitemap } = await import('../app/sitemap');
    const entries = await sitemap();
    // Shop URLs for all approved tenants are still emitted…
    expect(entries.filter((e) => /\/en\/s\/shop-\d+$/.test(e.url))).toHaveLength(260);
    // …but product enumeration is capped at 250 fetches.
    expect(productFetches).toBe(250);
  });

  it('fails closed to the static home entry when the shop list is unreachable', async () => {
    fetchMock.mockRejectedValue(new Error('API down'));
    const { default: sitemap } = await import('../app/sitemap');
    const { SITE_URL } = await import('./seo');

    const entries = await sitemap();
    expect(entries).toHaveLength(1);
    expect(entries[0].url).toBe(`${SITE_URL}/en`);
  });
});
