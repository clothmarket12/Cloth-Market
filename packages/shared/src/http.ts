import type { ProblemDetails } from './contracts.js';

export interface ApiResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface ApiResponseErrorOptions {
  status: number;
  code?: string;
  problem?: Partial<ProblemDetails>;
  field?: string;
  retryAfterSeconds?: number;
  thresholdPercent?: number;
}

export class ApiResponseError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly problem?: Partial<ProblemDetails>;
  readonly field?: string;
  readonly retryAfterSeconds?: number;
  readonly thresholdPercent?: number;

  constructor(message: string, options: ApiResponseErrorOptions) {
    super(message);
    this.name = 'ApiResponseError';
    Object.setPrototypeOf(this, ApiResponseError.prototype);
    this.status = options.status;
    this.code = options.code;
    this.problem = options.problem;
    this.field = options.field;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.thresholdPercent = options.thresholdPercent;
  }
}

function formatMessageField(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (Array.isArray(value)) {
    const joined = value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter(Boolean)
      .join('; ');
    if (joined) return joined;
  }
  return undefined;
}

export async function parseApiResponse<T = unknown>(res: ApiResponseLike): Promise<T> {
  const text = await res.text();
  const trimmed = text.trim();
  let parsed: unknown = null;
  let parseFailed = false;
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parseFailed = true;
    }
  }

  if (res.ok) {
    if (!trimmed) {
      return undefined as T;
    }
    if (parseFailed) {
      throw new ApiResponseError('Unexpected non-JSON response from server', {
        status: res.status,
        code: 'INVALID_RESPONSE',
      });
    }
    return parsed as T;
  }

  const obj =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Partial<ProblemDetails>)
      : undefined;

  let extractedMessage: string | undefined;
  if (obj) {
    extractedMessage =
      formatMessageField(obj.detail) ??
      formatMessageField(obj.message) ??
      formatMessageField(obj.title);
  }

  if (!extractedMessage) {
    if (trimmed && !trimmed.startsWith('<')) {
      extractedMessage = trimmed.slice(0, 200);
    } else if (res.statusText && res.statusText.trim()) {
      extractedMessage = `HTTP ${res.status} ${res.statusText.trim()}`;
    } else {
      extractedMessage = `HTTP ${res.status} Request failed`;
    }
  }

  throw new ApiResponseError(extractedMessage, {
    status: res.status,
    code: typeof obj?.code === 'string' ? obj.code : undefined,
    problem: obj,
    field: typeof obj?.field === 'string' ? obj.field : undefined,
    retryAfterSeconds:
      typeof obj?.retry_after_seconds === 'number' ? obj.retry_after_seconds : undefined,
    thresholdPercent:
      typeof obj?.threshold_percent === 'number' ? obj.threshold_percent : undefined,
  });
}
