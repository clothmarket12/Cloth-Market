import assert from 'node:assert/strict';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  code: string;
  message: string;
  field?: string;
  retry_after_seconds?: number;
  threshold_percent?: number;
  [key: string]: unknown;
}

export interface ParsedResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  data: T;
  rawText: string;
  isJson: boolean;
  parseError?: string;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  rawBody?: string;
  token?: string;
  elevationToken?: string;
  apiKey?: string;
  idempotencyKey?: string;
  devTenantId?: string;
  devUserId?: string;
  devRole?: string;
}

/**
 * Parses an arbitrary HTTP text body safely (never crashes on HTML 502/504 or
 * malformed JSON payloads — F-064).
 */
export function parseSafeText<T = unknown>(
  status: number,
  headers: Headers | Record<string, string>,
  rawText: string
): ParsedResponse<T> {
  const normalizedHeaders = headers instanceof Headers ? headers : new Headers(headers);
  const ok = status >= 200 && status < 300;
  const trimmed = rawText.trim();
  const contentType = normalizedHeaders.get('content-type')?.toLowerCase() ?? '';
  const looksLikeJson =
    contentType.includes('json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');

  if (!trimmed) {
    return {
      status,
      ok,
      headers: normalizedHeaders,
      data: null as T,
      rawText,
      isJson: false
    };
  }

  if (looksLikeJson) {
    try {
      const parsed = JSON.parse(rawText) as T;
      return {
        status,
        ok,
        headers: normalizedHeaders,
        data: parsed,
        rawText,
        isJson: true
      };
    } catch (err) {
      return {
        status,
        ok,
        headers: normalizedHeaders,
        data: rawText as unknown as T,
        rawText,
        isJson: false,
        parseError: err instanceof Error ? err.message : String(err)
      };
    }
  }

  return {
    status,
    ok,
    headers: normalizedHeaders,
    data: rawText as unknown as T,
    rawText,
    isJson: false
  };
}

export async function parseSafeResponse<T = unknown>(res: Response): Promise<ParsedResponse<T>> {
  const rawText = await res.text();
  return parseSafeText<T>(res.status, res.headers, rawText);
}

/**
 * Asserts that a response conforms to ClothMarket's RFC 7807 `ProblemDetails`
 * contract (`type`, `title`, `status`, `detail`, `code`, `message`).
 */
export function expectProblem(
  res: Pick<ParsedResponse, 'status' | 'data' | 'rawText' | 'isJson'>,
  expectedStatus: number,
  expectedCode?: string
): ProblemDetails {
  assert.equal(
    res.status,
    expectedStatus,
    `Expected HTTP ${expectedStatus} but got ${res.status}. Body: ${res.rawText.slice(0, 500)}`
  );
  assert.equal(
    res.isJson && res.data !== null && typeof res.data === 'object',
    true,
    `Expected JSON ProblemDetails object for HTTP ${expectedStatus}, got: ${res.rawText.slice(0, 300)}`
  );

  const body = res.data as Record<string, unknown>;
  assert.equal(typeof body.type, 'string', `ProblemDetails missing string 'type': ${res.rawText}`);
  assert.equal(typeof body.title, 'string', `ProblemDetails missing string 'title': ${res.rawText}`);
  assert.equal(body.status, expectedStatus, `ProblemDetails.status mismatch: ${res.rawText}`);
  assert.equal(typeof body.detail, 'string', `ProblemDetails missing string 'detail': ${res.rawText}`);
  assert.equal(typeof body.code, 'string', `ProblemDetails missing string 'code': ${res.rawText}`);
  assert.equal(typeof body.message, 'string', `ProblemDetails missing string 'message': ${res.rawText}`);

  if (expectedCode !== undefined) {
    assert.equal(
      body.code,
      expectedCode,
      `Expected ProblemDetails.code='${expectedCode}', got '${String(body.code)}'. Body: ${res.rawText}`
    );
  }

  return body as ProblemDetails;
}

export class ApiClient {
  public readonly baseUrl: string;
  private readonly defaultHeaders: Record<string, string>;

  constructor(baseUrl: string, defaultHeaders: Record<string, string> = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.defaultHeaders = { ...defaultHeaders };
  }

  withHeaders(headers: Record<string, string>): ApiClient {
    return new ApiClient(this.baseUrl, { ...this.defaultHeaders, ...headers });
  }

  withToken(token: string): ApiClient {
    return this.withHeaders({ Authorization: `Bearer ${token}` });
  }

  withApiKey(apiKey: string): ApiClient {
    return this.withHeaders({ 'X-Api-Key': apiKey });
  }

  withDevHeaders(tenantId: string, userId: string, role = 'owner'): ApiClient {
    return this.withHeaders({
      'X-Dev-Tenant-Id': tenantId,
      'X-Dev-User-Id': userId,
      'X-Dev-Role': role
    });
  }

  private buildUrl(endpointPath: string, query?: RequestOptions['query']): string {
    const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const url = new URL(`${this.baseUrl}${cleanPath}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  async request<T = unknown>(
    method: string,
    endpointPath: string,
    opts: RequestOptions = {}
  ): Promise<ParsedResponse<T>> {
    const headers: Record<string, string> = {
      ...this.defaultHeaders,
      ...(opts.headers ?? {})
    };

    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.elevationToken) headers['X-Elevation-Token'] = opts.elevationToken;
    if (opts.apiKey) headers['X-Api-Key'] = opts.apiKey;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    if (opts.devTenantId) headers['X-Dev-Tenant-Id'] = opts.devTenantId;
    if (opts.devUserId) headers['X-Dev-User-Id'] = opts.devUserId;
    if (opts.devRole) headers['X-Dev-Role'] = opts.devRole;

    let bodyToSend: string | undefined;
    if (opts.rawBody !== undefined) {
      bodyToSend = opts.rawBody;
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    } else if (opts.body !== undefined) {
      bodyToSend = JSON.stringify(opts.body);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const res = await fetch(this.buildUrl(endpointPath, opts.query), {
      method,
      headers,
      body: bodyToSend
    });

    return parseSafeResponse<T>(res);
  }

  get<T = unknown>(endpointPath: string, opts?: RequestOptions): Promise<ParsedResponse<T>> {
    return this.request<T>('GET', endpointPath, opts);
  }

  post<T = unknown>(endpointPath: string, body?: unknown, opts?: RequestOptions): Promise<ParsedResponse<T>> {
    return this.request<T>('POST', endpointPath, { ...opts, body });
  }

  patch<T = unknown>(endpointPath: string, body?: unknown, opts?: RequestOptions): Promise<ParsedResponse<T>> {
    return this.request<T>('PATCH', endpointPath, { ...opts, body });
  }

  put<T = unknown>(endpointPath: string, body?: unknown, opts?: RequestOptions): Promise<ParsedResponse<T>> {
    return this.request<T>('PUT', endpointPath, { ...opts, body });
  }

  delete<T = unknown>(endpointPath: string, opts?: RequestOptions): Promise<ParsedResponse<T>> {
    return this.request<T>('DELETE', endpointPath, opts);
  }
}
