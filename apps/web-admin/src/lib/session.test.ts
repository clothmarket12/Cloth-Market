// AUD-C1-038: bounded admin requests — every fetchWithRefresh attempt carries
// AbortSignal.timeout(20s), a timed-out GET is retried exactly once, and the
// AbortError is mapped to a clear human-readable timeout message so callers'
// finally blocks always clear their busy state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRefresh, REQUEST_TIMEOUT_MS, RequestTimeoutError } from './session';

const fetchMock = vi.fn();

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function okResponse(): Response {
  return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('fetchWithRefresh timeout (AUD-C1-038)', () => {
  it('retries a timed-out GET exactly once, then throws a clear timeout error', async () => {
    fetchMock.mockRejectedValue(abortError());
    const err = await fetchWithRefresh('/admin/shops', { method: 'GET' }, false).catch((e) => e);
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect(err.name).toBe('RequestTimeoutError');
    expect(err.code).toBe('TIMEOUT');
    expect(err.message).toContain('timed out');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry a timed-out POST (non-idempotent) and still maps the error', async () => {
    fetchMock.mockRejectedValue(abortError());
    await expect(
      fetchWithRefresh('/admin/shops/1/suspend', { method: 'POST' }, false)
    ).rejects.toBeInstanceOf(RequestTimeoutError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes a 20s AbortSignal on every attempt and returns successful responses untouched', async () => {
    fetchMock.mockResolvedValue(okResponse());
    const res = await fetchWithRefresh('/admin/kpis', { method: 'GET' }, false);
    expect(res.status).toBe(200);
    expect(REQUEST_TIMEOUT_MS).toBe(20_000);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.signal as AbortSignal).aborted).toBe(false);
  });

  it('rethrows non-timeout network errors unchanged (no retry, no mislabel)', async () => {
    const network = new TypeError('Failed to fetch');
    fetchMock.mockRejectedValue(network);
    await expect(fetchWithRefresh('/admin/shops', { method: 'GET' }, false)).rejects.toBe(network);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
