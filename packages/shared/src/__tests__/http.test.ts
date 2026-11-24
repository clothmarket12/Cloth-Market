import { describe, expect, it } from 'vitest';
import { ApiResponseError, parseApiResponse, type ApiResponseLike } from '../index.js';

function mockResponse(
  init: { ok: boolean; status: number; statusText?: string; body: string },
): ApiResponseLike {
  return {
    ok: init.ok,
    status: init.status,
    statusText: init.statusText,
    headers: { get: () => null },
    async text() {
      return init.body;
    },
  };
}

describe('parseApiResponse', () => {
  it('parses 200 JSON responses and 204 empty responses', async () => {
    const data = await parseApiResponse<{ id: string }>(
      mockResponse({ ok: true, status: 200, body: '{"id":"123"}' }),
    );
    expect(data).toEqual({ id: '123' });

    const empty = await parseApiResponse<void>(
      mockResponse({ ok: true, status: 204, body: '' }),
    );
    expect(empty).toBeUndefined();

    const jsonNull = await parseApiResponse<null>(
      mockResponse({ ok: true, status: 200, body: 'null' }),
    );
    expect(jsonNull).toBeNull();
  });

  it('rejects 200 non-JSON HTML responses safely', async () => {
    await expect(
      parseApiResponse(mockResponse({ ok: true, status: 200, body: '<html>proxy</html>' })),
    ).rejects.toMatchObject({
      name: 'ApiResponseError',
      status: 200,
      code: 'INVALID_RESPONSE',
    });
  });

  it('parses RFC 7807 ProblemDetails and Nest array validation errors', async () => {
    let caught: unknown;
    try {
      await parseApiResponse(
        mockResponse({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          body: JSON.stringify({
            type: 'https://clothmarket.pk/problems/PIN_ELEVATION_REQUIRED',
            title: 'Forbidden',
            status: 403,
            detail: 'Manager PIN required above 20%',
            code: 'PIN_ELEVATION_REQUIRED',
            threshold_percent: 20,
          }),
        }),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiResponseError);
    const apiErr = caught as ApiResponseError;
    expect(apiErr.status).toBe(403);
    expect(apiErr.code).toBe('PIN_ELEVATION_REQUIRED');
    expect(apiErr.thresholdPercent).toBe(20);
    expect(apiErr.message).toBe('Manager PIN required above 20%');

    await expect(
      parseApiResponse(
        mockResponse({
          ok: false,
          status: 400,
          body: JSON.stringify({ message: ['phone is invalid', 'qty must be positive'] }),
        }),
      ),
    ).rejects.toThrow('phone is invalid; qty must be positive');
  });

  it('handles 502 HTML gateway errors without JSON parse crash', async () => {
    await expect(
      parseApiResponse(
        mockResponse({
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          body: '<!doctype html><html><body>502 Bad Gateway</body></html>',
        }),
      ),
    ).rejects.toMatchObject({
      status: 502,
      message: 'HTTP 502 Bad Gateway',
    });
  });
});
