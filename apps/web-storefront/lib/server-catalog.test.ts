import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  serverFetchProduct,
  serverFetchProducts,
  serverFetchShop,
  serverFetchShopSlugs,
  serverFetchShops
} from './server-catalog';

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

describe('serverFetchShop / serverFetchProducts / serverFetchProduct (cms-005)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('serverFetchShop returns ok and passes revalidate=60 + an AbortSignal', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ slug: 'demo', name: 'Demo' }), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await serverFetchShop('demo');
    expect(res.status).toBe('ok');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/s/demo');
    expect((init as RequestInit & { next?: { revalidate?: number } }).next?.revalidate).toBe(60);
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('serverFetchShop maps 404 -> not_found and 500 -> failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    expect((await serverFetchShop('demo')).status).toBe('not_found');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    expect((await serverFetchShop('demo')).status).toBe('failed');
  });

  it('serverFetchShop surfaces an abort (TimeoutError) as failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted.', 'TimeoutError');
      })
    );
    expect((await serverFetchShop('demo')).status).toBe('failed');
  });

  it('serverFetchProducts returns null on non-ok and passes a signal', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response('nope', { status: 500 })
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await serverFetchProducts('demo', '')).toBeNull();
    const [, init] = fetchMock.mock.calls[0];
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('serverFetchProduct maps 404 -> not_found and passes a signal', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response('nope', { status: 404 })
    );
    vi.stubGlobal('fetch', fetchMock);
    expect((await serverFetchProduct('demo', 'p1')).status).toBe('not_found');
    const [, init] = fetchMock.mock.calls[0];
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });
});

// AUD-C2-016: generateStaticParams' slug fetch must use the same 5s budget and
// fail closed to [] so a stalled API cannot hang `next build`.
describe('serverFetchShopSlugs (AUD-C2-016)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes a 5s AbortSignal and returns only well-formed slugs', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify([{ slug: 'a' }, { slug: 'b' }, { nope: true }, null]), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);

    expect(await serverFetchShopSlugs()).toEqual([{ slug: 'a' }, { slug: 'b' }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/marketplace/shops');
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('fails closed to [] when the fetch aborts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      })
    );
    expect(await serverFetchShopSlugs()).toEqual([]);
  });
});
