// AUD-C1-038: bounded admin requests — every fetchWithRefresh attempt carries
// AbortSignal.timeout(20s), a timed-out GET is retried exactly once, and the
// AbortError is mapped to a clear human-readable timeout message so callers'
// finally blocks always clear their busy state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAdminHeaders, fetchWithRefresh, REQUEST_TIMEOUT_MS, RequestTimeoutError } from './session';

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
  sessionStorage.clear();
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

describe('cross-tab refresh serialization (AUD-C4-026)', () => {
  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  it('serializes rotation across two tabs so neither loses the shared refresh token', async () => {
    // Minimal Web Locks stand-in: one FIFO queue per lock name.
    const queues = new Map<string, Promise<unknown>>();
    const requested: string[] = [];
    const locks = {
      request<T>(name: string, cb: () => Promise<T>): Promise<T> {
        requested.push(name);
        const prev = queues.get(name) ?? Promise.resolve();
        const run = prev.then(() => cb());
        queues.set(
          name,
          run.catch(() => undefined)
        );
        return run;
      }
    };
    Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
    try {
      // Each rotation consumes the presented token and mints the next one.
      const valid = new Set(['rt-1']);
      let n = 0;
      fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/auth/refresh')) {
          const { refresh_token } = JSON.parse(String(init?.body)) as { refresh_token: string };
          if (!valid.has(refresh_token)) return jsonResponse(401, { code: 'REFRESH_INVALID' });
          valid.delete(refresh_token);
          const next = 'rt-new-' + ++n;
          valid.add(next);
          return jsonResponse(200, { access_token: 'access-' + n, refresh_token: next });
        }
        return jsonResponse(200, {});
      });
      localStorage.setItem('cm-admin-token', 'old-access');
      sessionStorage.setItem('cm-admin-refresh', 'rt-1');
      // Two module instances stand in for two tabs sharing storage.
      vi.resetModules();
      const tabA = await import('./session');
      vi.resetModules();
      const tabB = await import('./session');
      const [a, b] = await Promise.all([tabA.refreshAccessToken(), tabB.refreshAccessToken()]);
      expect(a).toBe(true);
      expect(b).toBe(true);
      expect(requested).toContain('cm-admin-refresh');
      // Exactly one live refresh token remains and both tabs saved the newest.
      expect(valid.size).toBe(1);
      expect(sessionStorage.getItem('cm-admin-refresh')).toBe('rt-new-' + n);
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });
});

describe('buildAdminHeaders dev-identity gating (SYS3-ADM-001)', () => {
  it('sends Authorization — not the dev marker — when a token is stored', () => {
    localStorage.setItem('cm-admin-token', 'jwt-token');
    const headers = buildAdminHeaders(true);
    expect(headers.Authorization).toBe('Bearer jwt-token');
    expect(headers['X-Dev-User-Id']).toBeUndefined();
  });

  it('falls back to the dev-identity header only in DEV builds', () => {
    const headers = buildAdminHeaders(true);
    expect(headers['X-Dev-User-Id']).toBe('admin-1');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('sends Content-Type only in production builds (no dev-identity marker)', () => {
    const headers = buildAdminHeaders(false);
    expect(headers['X-Dev-User-Id']).toBeUndefined();
    expect(Object.keys(headers)).toEqual(['Content-Type']);
  });
});
