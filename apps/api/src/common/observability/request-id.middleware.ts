import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { requestFinished, requestStarted } from './metrics';

// DEV-011 (6.23): per-request correlation. The middleware echoes the client's
// X-Request-Id (or mints a UUID), stores it in AsyncLocalStorage so logJson
// can attach it to every log line of the request, and feeds the in-process
// HTTP counters (total, per-route, 4xx/5xx, in-flight) on response finish.

export interface RequestContext {
  requestId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/** The current request's id inside the request's async context; undefined elsewhere. */
export function getRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

// Reject header values that are clearly not request ids (comma lists,
// embedded CR/LF from header smuggling attempts, or absurd lengths) and mint
// a fresh id instead — the echoed header must always be safe to log.
function safeRequestId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return undefined;
  if (/[\r\n,]/.test(trimmed)) return undefined;
  return trimmed;
}

export function requestIdMiddleware(req: any, res: any, next: () => void): void {
  const requestId = safeRequestId(req?.headers?.['x-request-id']) ?? randomUUID();
  res.setHeader('X-Request-Id', requestId);
  requestStarted();
  const startedAt = process.hrtime.bigint();
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    // SYS-TST-008: duration in ms for the latency histogram (high-resolution
    // monotonic clock so sub-ms handlers are not rounded to zero).
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    requestFinished(req?.method, req?.originalUrl ?? req?.url ?? '/', res?.statusCode ?? 0, durationMs);
  };
  // 'finish' fires when the response is sent; 'close' covers aborted
  // connections so the in-flight gauge can never leak.
  res.on('finish', record);
  res.on('close', record);
  requestContext.run({ requestId }, next);
}
