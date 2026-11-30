// dash-03: api() session lifecycle — refresh-on-401 replay, expiry signal,
// revocation 403s, and the guards that keep ordinary errors inline.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

describe('api() session lifecycle (dash-03)', () => {
  it('replays a 401 request once after a successful refresh', async () => {
    vi.resetModules();
    const { api, saveSession } = await import('./api');
    saveSession('old-token', 'rt-1');
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { code: 'TOKEN_EXPIRED', message: 'Invalid or expired token' }))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: 'new-token', refresh_token: 'rt-2' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    expect(await api<{ ok: boolean }>('/orders')).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/auth/refresh');
    expect(localStorage.getItem('cm-dashboard-token')).toBe('new-token');
    expect(localStorage.getItem('cm-dashboard-refresh')).toBe('rt-2');
  });

  it('notifies session expiry once and clears tokens when refresh is rejected', async () => {
    vi.resetModules();
    const { api, saveSession, onSessionExpired } = await import('./api');
    saveSession('old-token', 'rt-revoked');
    const listener = vi.fn();
    onSessionExpired(listener);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { code: 'TOKEN_EXPIRED' }))
      .mockResolvedValueOnce(jsonResponse(401, { code: 'REFRESH_INVALID' }));
    await expect(api('/orders')).rejects.toMatchObject({ status: 401, code: 'TOKEN_EXPIRED' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('cm-dashboard-token')).toBeNull();
    expect(localStorage.getItem('cm-dashboard-refresh')).toBeNull();
  });

  it('treats revocation 403 codes as session-fatal', async () => {
    vi.resetModules();
    const { api, saveSession, onSessionExpired } = await import('./api');
    saveSession('tok', 'rt');
    const listener = vi.fn();
    onSessionExpired(listener);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, { code: 'MEMBERSHIP_REVOKED', message: 'Staff membership is no longer active' }))
      .mockResolvedValueOnce(jsonResponse(401, { code: 'REFRESH_INVALID' }));
    await expect(api('/orders')).rejects.toMatchObject({ status: 403, code: 'MEMBERSHIP_REVOKED' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('leaves ordinary permission 403s inline (no expiry)', async () => {
    vi.resetModules();
    const { api, saveSession, onSessionExpired } = await import('./api');
    saveSession('tok', 'rt');
    const listener = vi.fn();
    onSessionExpired(listener);
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { code: 'ROLE_FORBIDDEN', message: 'Only owners can do that' }));
    await expect(api('/products')).rejects.toMatchObject({ status: 403, code: 'ROLE_FORBIDDEN' });
    expect(listener).not.toHaveBeenCalled();
    expect(localStorage.getItem('cm-dashboard-token')).toBe('tok');
  });

  it('does not treat /auth/* 401s as session-fatal (login errors stay inline)', async () => {
    vi.resetModules();
    const { api, onSessionExpired } = await import('./api');
    const listener = vi.fn();
    onSessionExpired(listener);
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { code: 'PIN_INVALID', message: 'Invalid or expired code' }));
    await expect(api('/auth/otp/verify')).rejects.toMatchObject({ status: 401 });
    expect(listener).not.toHaveBeenCalled();
  });

  // dash-22: bounded requests — timeouts, one retry for idempotent GETs,
  // non-JSON bodies must never throw SyntaxError.
  it('rejects a 502 with an HTML body with the HTTP status, not a SyntaxError', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    const html502 = () =>
      new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
    fetchMock.mockResolvedValueOnce(html502()).mockResolvedValueOnce(html502());
    await expect(api('/orders')).rejects.toMatchObject({ status: 502 });
    await expect(api('/orders')).rejects.toSatisfy((e: Error) => e.message.includes('502'));
  });

  it('resolves undefined for an empty 204 body', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await api('/orders')).toBeUndefined();
  });

  it('retries a failed GET exactly once on a network error', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    expect(await api<{ ok: boolean }>('/orders')).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a failed POST (non-idempotent)', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api('/orders', 'POST', {})).rejects.toMatchObject({ code: 'NETWORK' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps an abort to code TIMEOUT (POST never retries)', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
    await expect(api('/orders', 'POST', {})).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('carries an AbortSignal on every request', async () => {
    vi.resetModules();
    const { api } = await import('./api');
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    await api('/orders');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('boundedFetch (AUD-C2-024)', () => {
  it('attaches a 20s AbortSignal and returns the response untouched', async () => {
    vi.resetModules();
    const { boundedFetch, REQUEST_TIMEOUT_MS } = await import('./api');
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    const res = await boundedFetch('/auth/refresh', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(REQUEST_TIMEOUT_MS).toBe(20_000);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.signal as AbortSignal).aborted).toBe(false);
  });

  it('maps an aborted socket to a clear RequestTimeoutError', async () => {
    vi.resetModules();
    const { boundedFetch, RequestTimeoutError } = await import('./api');
    fetchMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
    const err = await boundedFetch('/auth/refresh', { method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect(err.name).toBe('RequestTimeoutError');
    expect(err.code).toBe('TIMEOUT');
    expect(err.message).toContain('timed out');
  });

  it('rethrows non-timeout network errors unchanged', async () => {
    vi.resetModules();
    const { boundedFetch } = await import('./api');
    const network = new TypeError('Failed to fetch');
    fetchMock.mockRejectedValueOnce(network);
    await expect(boundedFetch('/x')).rejects.toBe(network);
  });

  it('unpins refreshAccessToken when the refresh request times out', async () => {
    vi.resetModules();
    const { refreshAccessToken, saveSession } = await import('./api');
    saveSession('tok', 'rt-1');
    // A hung socket aborts every attempt; refreshInFlight must still clear in
    // its finally block so the next 401 recovery can try again.
    fetchMock.mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));
    expect(await refreshAccessToken()).toBe(false);
    expect(await refreshAccessToken()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
