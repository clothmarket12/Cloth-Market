import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// cms-019: client contract tests for lib/api.ts. Module-level API_BASE reads
// NEXT_PUBLIC_API_BASE at import time, so stub the env and import dynamically
// (mirrors security-headers.test.ts / image-host.test.ts).
const fetchMock = vi.fn<typeof fetch>();

function okJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function lastCall(): [string, RequestInit | undefined] {
  const [url, init] = fetchMock.mock.calls[0] as [string | URL | Request, RequestInit | undefined];
  return [String(url), init];
}

describe('storefront api client contracts (cms-019)', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_API_BASE', undefined);
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('requestReturnByToken POSTs /returns/by-token/<token> with the item payload', async () => {
    const { requestReturnByToken } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ ok: true, id: 'ret-1' }));

    const result = await requestReturnByToken('  tok a/b ', {
      order_item_id: 'item-1',
      qty: 2,
      reason: 'Wrong size'
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = lastCall();
    expect(url).toBe('http://localhost:3000/api/v1/returns/by-token/tok%20a%2Fb');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      order_item_id: 'item-1',
      qty: 2,
      reason: 'Wrong size'
    });
    expect(result).toEqual({ ok: true, id: 'ret-1' });
  });

  it('requestReturn POSTs /returns with the normalized phone', async () => {
    const { requestReturn } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ ok: true, id: 'ret-2' }));

    const result = await requestReturn({
      order_number: 'ORD-77',
      phone: '0321 1234567',
      order_item_id: 'item-2',
      qty: 1,
      reason: 'Damaged',
      slug: 'my-shop'
    });

    const [url, init] = lastCall();
    expect(url).toBe('http://localhost:3000/api/v1/returns');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      order_number: 'ORD-77',
      phone: '03211234567',
      order_item_id: 'item-2',
      qty: 1,
      reason: 'Damaged',
      slug: 'my-shop'
    });
    expect(result).toEqual({ ok: true, id: 'ret-2' });
  });

  it('getCartQuote POSTs /s/<slug>/cart/quote with items and zone_id', async () => {
    const { getCartQuote } = await import('./api');
    const quote = {
      lines: [],
      subtotalPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 15000,
      totalPaisa: 15000,
      taxBreakdown: []
    };
    fetchMock.mockResolvedValueOnce(okJson(quote));

    const result = await getCartQuote('my shop', [{ variantId: 'v1', qty: 2 }], 'zone-9');

    const [url, init] = lastCall();
    expect(url).toBe('http://localhost:3000/api/v1/s/my%20shop/cart/quote');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      items: [{ variantId: 'v1', qty: 2 }],
      zone_id: 'zone-9'
    });
    expect(result).toEqual(quote);
  });

  it('getCartQuote omits zone_id when no zone is selected', async () => {
    const { getCartQuote } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({
        lines: [],
        subtotalPaisa: 0,
        taxPaisa: 0,
        shippingPaisa: 0,
        totalPaisa: 0,
        taxBreakdown: []
      })
    );

    await getCartQuote('s', [{ variantId: 'v1', qty: 1 }]);

    const [, init] = lastCall();
    expect(JSON.parse(String(init?.body))).toEqual({ items: [{ variantId: 'v1', qty: 1 }] });
  });

  it('getCartQuote forwards a supersede signal composed with the timeout (SYS-PERF-009)', async () => {
    const { getCartQuote } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({
        lines: [],
        subtotalPaisa: 0,
        taxPaisa: 0,
        shippingPaisa: 0,
        totalPaisa: 0,
        taxBreakdown: []
      })
    );
    const controller = new AbortController();

    await getCartQuote('s', [{ variantId: 'v1', qty: 1 }], undefined, controller.signal);

    const [, init] = lastCall();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });

  it('throws the server message on non-ok responses (requestReturnByToken)', async () => {
    const { requestReturnByToken } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({ message: 'Item already returned', code: 'ALREADY_RETURNED' }, 409)
    );

    await expect(
      requestReturnByToken('tok', { order_item_id: 'i', qty: 1, reason: 'x' })
    ).rejects.toThrow('Item already returned');
  });

  it('falls back to a generic message when the error body is not JSON', async () => {
    const { requestReturnByToken } = await import('./api');
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));

    await expect(
      requestReturnByToken('tok', { order_item_id: 'i', qty: 1, reason: 'x' })
    ).rejects.toThrow('Return request failed');
  });

  it('getCartQuote errors carry status, code and the server quote', async () => {
    const { getCartQuote } = await import('./api');
    const quote = {
      lines: [],
      subtotalPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 0,
      taxBreakdown: []
    };
    fetchMock.mockResolvedValueOnce(
      okJson({ message: 'Variant out of stock', code: 'STOCK_INSUFFICIENT', quote }, 409)
    );

    const err = (await getCartQuote('s', [{ variantId: 'v1', qty: 1 }]).then(
      () => null,
      (e: unknown) => e
    )) as Error & { status?: number; code?: string; quote?: unknown } | null;

    expect(err).not.toBeNull();
    expect(err!.message).toBe('Variant out of stock');
    expect(err!.status).toBe(409);
    expect(err!.code).toBe('STOCK_INSUFFICIENT');
    expect(err!.quote).toEqual(quote);
  });

  // AUD-C1-017: content reports now go through the BFF (POST /account/reports),
  // which attaches the httpOnly cookie token — no legacy localStorage read.
  it('createContentReport POSTs the BFF /account/reports without a bearer token', async () => {
    const { createContentReport } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({ id: 'rep-1', target_type: 'shop', target_id: 'shop-1', status: 'open' })
    );

    const result = await createContentReport({
      target_type: 'shop',
      target_id: '  shop-1 ',
      reason: '  Misleading listing '
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = lastCall();
    expect(url).toBe('/account/reports');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      target_type: 'shop',
      target_id: 'shop-1',
      reason: 'Misleading listing'
    });
    // AUD-C1-019: the BFF call always carries the 5s deadline.
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({ id: 'rep-1', target_type: 'shop', target_id: 'shop-1', status: 'open' });
  });

  it('createContentReport forwards anonymous:true on the stale-session retry', async () => {
    const { createContentReport } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({ id: 'rep-2', target_type: 'product', target_id: 'p-1', status: 'open' })
    );

    await createContentReport({
      target_type: 'product',
      target_id: 'p-1',
      reason: 'Counterfeit',
      anonymous: true
    });

    const [, init] = lastCall();
    expect(JSON.parse(String(init?.body))).toEqual({
      target_type: 'product',
      target_id: 'p-1',
      reason: 'Counterfeit',
      anonymous: true
    });
  });

  it('createContentReport maps a 401 to CustomerAuthError so ReportForm retries', async () => {
    const { createContentReport, CustomerAuthError } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401)
    );

    await expect(
      createContentReport({ target_type: 'shop', target_id: 's', reason: 'x' })
    ).rejects.toBeInstanceOf(CustomerAuthError);
  });

  // AUD-C1-019: timeout helpers.
  it('timeoutSignal composes a caller signal so aborting it aborts the fetch signal', async () => {
    const { timeoutSignal } = await import('./api');
    const ctrl = new AbortController();
    const signal = timeoutSignal(ctrl.signal);

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    ctrl.abort();
    expect(signal.aborted).toBe(true);
  });

  it('timeoutSignal returns a fresh un-aborted signal without a caller signal', async () => {
    const { timeoutSignal } = await import('./api');
    const signal = timeoutSignal();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  // AUD-C3-017: legacy engines have AbortSignal.timeout but not .any; the helper
  // must degrade to the timeout signal instead of throwing before fetch.
  it('timeoutSignal degrades gracefully when AbortSignal.any is missing', async () => {
    const { timeoutSignal } = await import('./api');
    const anyFn = AbortSignal.any;
    (AbortSignal as unknown as { any?: unknown }).any = undefined;
    try {
      const ctrl = new AbortController();
      const signal = timeoutSignal(ctrl.signal);
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
      // Supersede-abort is lost on legacy engines, but it must not throw.
      ctrl.abort();
      expect(signal.aborted).toBe(false);
    } finally {
      (AbortSignal as unknown as { any: typeof anyFn }).any = anyFn;
    }
  });

  it('isTimeoutError recognises TimeoutError but not a caller-side AbortError', async () => {
    const { isTimeoutError } = await import('./api');
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const abortErr = new DOMException('The operation was aborted', 'AbortError');

    expect(isTimeoutError(timeoutErr)).toBe(true);
    expect(isTimeoutError(abortErr)).toBe(false);
    expect(isTimeoutError(new Error('boom'))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
  });

  it('getShop passes an AbortSignal (5s deadline) to fetch', async () => {
    const { getShop } = await import('./api');
    fetchMock.mockResolvedValueOnce(
      okJson({ slug: 's', name: 'S', city: '', description: '', categories: [], featured: [] })
    );

    await getShop('s');

    const [, init] = lastCall();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  // AUD-C1-020: a failed catalog read must not masquerade as an empty catalog.
  it('getShopProducts throws on a non-OK response instead of returning empty data', async () => {
    const { getShopProducts } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ message: 'down' }, 500));

    await expect(getShopProducts('my-shop', 1, 24)).rejects.toThrow('CATALOG_LOAD_FAILED');
  });

  it('getShopProducts returns the payload on success', async () => {
    const { getShopProducts } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ data: [], meta: { total: 0, page: 1 } }));

    await expect(getShopProducts('my-shop', 1, 24)).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 1 }
    });
  });

  // AUD-C2-019: a 404 (deleted/hidden product) must be distinguishable from an
  // outage/timeout so ProductDetails can render a terminal not-found state.
  it('getShopProduct throws PRODUCT_NOT_FOUND on a 404', async () => {
    const { getShopProduct } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ message: 'Product not found' }, 404));

    await expect(getShopProduct('my-shop', 'p1')).rejects.toThrow('PRODUCT_NOT_FOUND');
  });

  it('getShopProduct throws PRODUCT_LOAD_FAILED on a non-404 error status', async () => {
    const { getShopProduct } = await import('./api');
    fetchMock.mockResolvedValueOnce(okJson({ message: 'down' }, 500));

    await expect(getShopProduct('my-shop', 'p1')).rejects.toThrow('PRODUCT_LOAD_FAILED');
  });

  it('getShopProduct maps a timeout to PRODUCT_LOAD_FAILED', async () => {
    const { getShopProduct } = await import('./api');
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));

    await expect(getShopProduct('my-shop', 'p1')).rejects.toThrow('PRODUCT_LOAD_FAILED');
  });

  it('getShopProduct returns the product on success', async () => {
    const { getShopProduct } = await import('./api');
    const product = { id: 'p1', name: 'Kurta', description: '', images: [], variants: [] };
    fetchMock.mockResolvedValueOnce(okJson(product));

    await expect(getShopProduct('my-shop', 'p1')).resolves.toEqual(product);
  });
});
