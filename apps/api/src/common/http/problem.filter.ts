import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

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
  private readonly logger = new Logger('ExceptionFilter');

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
        if (typeof b.field === 'string') extra.field = b.field;
        if (typeof b.retry_after_seconds === 'number') extra.retry_after_seconds = b.retry_after_seconds;
        if (typeof b.threshold_percent === 'number') extra.threshold_percent = b.threshold_percent;
      }
    } else {
      // Unexpected errors must not leak internals; log the full stack.
      this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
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
