import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverFetchShops } from './server-catalog';

const SHOP_ROW = { slug: 'demo-shop', shop_name: 'Demo', city: 'Lahore', product_count: '3' };

describe('serverFetchShops (cms-008)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns rows for a 200 array response and caches with revalidate=300', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify([SHOP_ROW]), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const rows = await serverFetchShops();
    expect(rows).toEqual([SHOP_ROW]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/marketplace/shops');
    expect((init as RequestInit & { next?: { revalidate?: number } }).next?.revalidate).toBe(300);
  });

  it('returns null on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    expect(await serverFetchShops()).toBeNull();
  });

  it('returns null on a non-array body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    expect(await serverFetchShops()).toBeNull();
  });

  it('returns null on a thrown network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    expect(await serverFetchShops()).toBeNull();
  });
});
