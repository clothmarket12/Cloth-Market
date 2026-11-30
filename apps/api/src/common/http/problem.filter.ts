import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { logJson } from '../observability/json-log';
import { captureError } from '../observability/sentry';

// M-10 / API-Spec: every error is an RFC 7807 application/problem+json
// document: { type, title, status, detail, code, field }. The legacy
// `code`/`message` fields are preserved so existing clients keep working.
interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: string;
  message: string;
  [key: string]: unknown;
}

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable'
};

@Catch()
export class ProblemFilter implements ExceptionFilter {

  // AUD-C1-051: 5xx logging must go through the observability module's JSON
  // logger so the key-based redaction applies — the Nest Logger writes plain
  // text that bypasses it. Strip the query string from the logged URL (query
  // params can carry phones/OTP codes), mirroring metrics' normalizeRoutePath.
  private static logPath(req: { method?: string; originalUrl?: string; url?: string }): string {
    const raw = (req.originalUrl ?? req.url ?? '').split('?')[0];
    // AUD-C2-036 / AUD-C4-027: the by-token routes carry an unguessable md5
    // token IN THE PATH (deliberately unauthenticated) — normalize it before
    // the URL reaches logs/Sentry. The mask is prefix-agnostic so it covers
    // /returns/by-token/:token as well as /track/by-token/:token: the token
    // is a capability, not an id, wherever it appears.
    const safe = raw.replace(/\/by-token\/[0-9a-f]{32}(\/|$)/i, '/by-token/:token$1');
    return `${req.method ?? ''} ${safe}`;
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<any>();
    const req = ctx.getRequest<any>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let detail = 'An unexpected error occurred';
    const extra: Record<string, unknown> = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        code = body;
        detail = body;
      } else if (body && typeof body === 'object') {
        const b = body as Record<string, unknown>;
        if (Array.isArray(b.message)) {
          // class-validator failures arrive as an array of messages.
          code = 'VALIDATION_ERROR';
          detail = b.message.join('; ');
        } else if (typeof b.message === 'string') {
          code = typeof b.code === 'string' ? (b.code as string) : b.message;
          detail = b.message;
        }
        if (typeof b.code === 'string' && !Array.isArray(b.message)) code = b.code;
        // Preserve an explicit RFC 7807 `detail` override from the exception
        // body (e.g. LABEL_UNKNOWN_CODE carries the offending code so clients
        // can surface it without parsing the human-readable detail text).
        if (typeof b.detail === 'string') extra.detail = b.detail;
        if (typeof b.field === 'string') extra.field = b.field;
        if (typeof b.retry_after_seconds === 'number') extra.retry_after_seconds = b.retry_after_seconds;
        if (typeof b.threshold_percent === 'number') extra.threshold_percent = b.threshold_percent;
        // adm-01: TOTP-enrollment handoff fields must reach the client
        // (enroll_token is the short-lived totp_enroll JWT, expires_in its
        // validity in seconds).
        if (typeof b.enroll_token === 'string') extra.enroll_token = b.enroll_token;
        if (typeof b.expires_in === 'number') extra.expires_in = b.expires_in;
        // cms-012 (4.24): PRICE_CHANGED carries a fresh cart quote so the
        // checkout page can apply it and let the customer re-confirm.
        if (b.quote && typeof b.quote === 'object') extra.quote = b.quote;
      }
      if (status >= 500) {
        // AUD-C1-051: JSON log with redaction; the query string is stripped
        // from the URL so sensitive params never reach the log.
        logJson('error', ProblemFilter.logPath(req), { status, code, detail });
        // DEV-014 (6.25): 5xx responses are exactly the class errors worth
        // shipping — capture with the request context (no-op without SENTRY_DSN).
        captureError(exception, {
          method: req.method,
          url: ProblemFilter.logPath(req),
          status,
          code
        });
      }
      // F-38: Never leak raw SQL/TypeORM error strings in 5xx or catch-all responses
      if (
        /invalid input syntax for type uuid|violates foreign key|violates unique constraint|relation ".*" does not exist|column ".*" of relation/i.test(
          detail
        )
      ) {
        if (/invalid input syntax for type uuid/i.test(detail)) {
          status = HttpStatus.BAD_REQUEST;
          code = 'INVALID_UUID';
          detail = 'Invalid UUID identifier';
        } else if (/violates unique constraint/i.test(detail)) {
          status = HttpStatus.CONFLICT;
          code = 'DUPLICATE_RESOURCE';
          detail = 'A record with the same unique identifier already exists';
        } else {
          status = HttpStatus.INTERNAL_SERVER_ERROR;
          code = 'INTERNAL_ERROR';
          detail = 'An unexpected database error occurred';
        }
      }
    } else {
      // Unexpected errors must not leak internals to the client; the full
      // stack still ships to the JSON log (redaction applies to the field
      // KEYS, not the stack text — the client-facing detail is sanitized below).
      logJson('error', ProblemFilter.logPath(req), {
        error: exception instanceof Error ? (exception.stack ?? exception.message) : String(exception)
      });
      // DEV-014 (6.25): non-Http exceptions are 500s by definition — report
      // them (no-op without SENTRY_DSN).
      captureError(exception, { method: req.method, url: ProblemFilter.logPath(req) });
      if (
        exception instanceof Error &&
        /invalid input syntax for type uuid/i.test(exception.message)
      ) {
        status = HttpStatus.BAD_REQUEST;
        code = 'INVALID_UUID';
        detail = 'Invalid UUID identifier';
      } else if (
        exception instanceof Error &&
        ((exception as { code?: string }).code === '23505' ||
          /violates unique constraint/i.test(exception.message))
      ) {
        status = HttpStatus.CONFLICT;
        code = 'DUPLICATE_RESOURCE';
        detail = 'A record with the same unique identifier already exists';
      } else if (exception instanceof Error && exception.message === 'STOCK_INSUFFICIENT') {
        status = HttpStatus.CONFLICT;
        code = 'STOCK_INSUFFICIENT';
        detail = 'Not enough stock';
      } else if (exception instanceof Error && exception.message === 'VARIANT_NOT_FOUND') {
        status = HttpStatus.NOT_FOUND;
        code = 'VARIANT_NOT_FOUND';
        detail = 'Variant not found';
      }
    }

    const title = TITLES[status] ?? String(status);
    // URN-safe code: RFC 8141 disallows spaces/slashes in the NSS.
    const urnCode = code.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
    const body: ProblemBody = {
      type: 'urn:clothmarket:error:' + urnCode,
      title,
      status,
      detail,
      instance: req.originalUrl ?? req.url ?? '',
      code,
      message: detail,
      ...extra
    };

    res.status(status).setHeader('Content-Type', 'application/problem+json').json(body);
  }
}
