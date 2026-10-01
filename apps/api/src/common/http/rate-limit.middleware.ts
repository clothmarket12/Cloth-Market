import { Injectable, NestMiddleware } from '@nestjs/common';

// H-07 / NFR-008: in-memory fixed-window rate limiting keyed by client IP.
// Deliberately dependency-free (the OTP endpoint has its own per-phone
// limiter); a Redis-backed limiter can replace this behind the same seam.
interface WindowEntry {
  start: number;
  count: number;
}

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  private readonly hits = new Map<string, WindowEntry>();

  use(req: any, res: any, next: () => void): void {
    const path: string = (req.originalUrl ?? req.url ?? '').split('?')[0];
    // Health checks are exempt so orchestrators never trip the limiter.
    if (path.startsWith('/api/v1/health')) {
      next();
      return;
    }

    const max = Math.max(1, Number(process.env.RATE_LIMIT_MAX ?? 1000));
    const windowMs = Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000));
    const xff: string | undefined = req.headers?.['x-forwarded-for'];
    const ip: string = typeof xff === 'string' && xff ? xff.split(',')[0].trim() : (req.ip ?? req.socket?.remoteAddress ?? 'unknown');

    const now = Date.now();
    const entry = this.hits.get(ip);
    if (!entry || now - entry.start >= windowMs) {
      this.hits.set(ip, { start: now, count: 1 });
    } else {
      entry.count += 1;
      if (entry.count > max) {
        const retryAfter = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
        res
          .status(429)
          .setHeader('Retry-After', String(retryAfter))
          .json({
            type: 'urn:clothmarket:error:rate_limited',
            title: 'Too Many Requests',
            status: 429,
            detail: 'Rate limit exceeded; retry after ' + retryAfter + 's',
            instance: path,
            code: 'RATE_LIMITED',
            message: 'Rate limit exceeded',
            retry_after_seconds: retryAfter
          });
        return;
      }
    }

    // Opportunistic pruning keeps long-running processes from leaking memory.
    if (this.hits.size > 10000) {
      for (const [key, value] of this.hits) {
        if (now - value.start >= windowMs) this.hits.delete(key);
      }
    }
    next();
  }
}
