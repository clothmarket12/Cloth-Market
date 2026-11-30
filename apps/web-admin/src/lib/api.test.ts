// AUD-C1-047: api() reads the body as text, parses only when non-empty, and
// checks res.ok before throwing — a gateway HTML 502 or an empty 204 must
// never surface a SyntaxError or hide the RFC 7807 code/message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';

const fetchMock = vi.fn();

function response(status: number, body: string, contentType = 'application/json'): Response {
  return new Response(body, { status, headers: { 'Content-Type': contentType } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  localStorage.clear();
});

describe('api() JSON guard (AUD-C1-047)', () => {
  it('returns the parsed body for a 200 JSON response', async () => {
    fetchMock.mockResolvedValue(response(200, JSON.stringify({ ok: true })));
    await expect(api('/admin/kpis')).resolves.toEqual({ ok: true });
  });

  it('throws ApiError (not SyntaxError) for a non-JSON 502 gateway page', async () => {
    fetchMock.mockResolvedValue(response(502, '<html><body>Bad Gateway</body></html>', 'text/html'));
    const err = (await api('/admin/shops').catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(SyntaxError);
    expect(err.status).toBe(502);
    expect(err.message).toBe('HTTP 502');
  });

  it('resolves undefined for an empty 204 body without throwing', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api('/admin/shops/1/suspend', 'POST')).resolves.toBeUndefined();
  });

  it('preserves the machine code and message of a JSON error body', async () => {
    fetchMock.mockResolvedValue(
      response(403, JSON.stringify({ code: 'TOTP_ENROLL_REQUIRED', message: '2FA enrolment required' }))
    );
    const err = (await api('/admin/shops').catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(403);
    expect(err.code).toBe('TOTP_ENROLL_REQUIRED');
    expect(err.message).toBe('2FA enrolment required');
  });
});
