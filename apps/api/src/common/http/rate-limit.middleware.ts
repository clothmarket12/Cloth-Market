import { Inject, Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

// H-07 / NFR-008 / F-36 / F-37: Fixed-window rate limiting backed by PostgreSQL
// (rate_limit_buckets) with in-memory fallback when no DataSource is present.
interface WindowEntry {
  start: number;
  count: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1): number {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.max(min, Math.trunc(parsed));
}

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  private readonly hits = new Map<string, WindowEntry>();
  private lastEvictionAt = 0;

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  use(req: any, res: any, next: () => void): void {
    const path: string = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (path.startsWith('/api/v1/health')) {
      next();
      return;
    }

    // P5-B02 / PR4-01 / F-009: Route tiering
    // Strict tier for sensitive auth, registration, OTP, checkout, returns, void
    // routes, and public order tracking (SEC-008: order numbers are per-tenant
    // sequences, so the number+phone lookup is enumerable).
    const isStrict =
      path.includes('/auth/') ||
      path.includes('/storefront/otp/') ||
      path.includes('/storefront/disputes') ||
      path.includes('/storefront/reports') ||
      path.includes('/track/') ||
      path.includes('/returns/by-token/') ||
      path.endsWith('/shops/register') ||
      (path.endsWith('/returns') && req?.method === 'POST') ||
      path.includes('/pos/checkout') ||
      /\/pos\/carts\/[^/]+\/checkout$/.test(path) ||
      /\/s\/[^/]+\/checkout$/.test(path) ||
      Boolean(path.match(/\/(orders|invoices)\/[^/]+\/void/));
    const tier = isStrict ? 'strict' : 'standard';

    // F-010: Strict finite positive integer parsing so non-numeric env vars never evaluate to NaN
    const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
    const defaultStandardMax = parsePositiveInt(process.env.RATE_LIMIT_MAX, isDevOrTest ? 5000 : 120, 1);
    const defaultStrictMax = parsePositiveInt(process.env.RATE_LIMIT_STRICT_MAX, isDevOrTest ? 5000 : 20, 1);
    const max = isStrict ? defaultStrictMax : defaultStandardMax;
    const windowMs = parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000, 1000);

    // F-37: Only trust X-Forwarded-For when TRUST_PROXY=true is explicitly configured
    const trustProxy = process.env.TRUST_PROXY === 'true';
    const xff: string | undefined = trustProxy ? req.headers?.['x-forwarded-for'] : undefined;
    const ip: string =
      typeof xff === 'string' && xff
        ? xff.split(',')[0].trim()
        : (req.ip ?? req.socket?.remoteAddress ?? 'unknown');

    const bucketKey = `${ip}:${tier}`;

    if (this.dataSource?.isInitialized) {
      void this.enforceDbRateLimit(bucketKey, path, max, windowMs, res, next);
      return;
    }

    this.enforceMemoryRateLimit(bucketKey, path, max, windowMs, res, next);
  }

  // PR4-01: Public maintenance helper for explicit or outbox eviction
  async pruneExpiredBuckets(): Promise<number> {
    if (!this.dataSource?.isInitialized) return 0;
    try {
      const res = await this.dataSource.query('DELETE FROM rate_limit_buckets WHERE reset_at < now()');
      return Array.isArray(res) ? res.length : (res?.[1] ?? 0);
    } catch {
      return 0;
    }
  }

  private async enforceDbRateLimit(
    key: string,
    path: string,
    max: number,
    windowMs: number,
    res: any,
    next: () => void
  ): Promise<void> {
    try {
      // Opportunistic eviction: prevent unbounded growth (P5-B02 / PR4-01)
      const nowMs = Date.now();
      if (nowMs - this.lastEvictionAt > 30000 || Math.random() < 0.05) {
        this.lastEvictionAt = nowMs;
        void this.dataSource!.query('DELETE FROM rate_limit_buckets WHERE reset_at < now()').catch(() => {});
      }

      const rows: { count: number; reset_at: Date }[] = await this.dataSource!.query(
        `INSERT INTO rate_limit_buckets (key, count, reset_at)
         VALUES ($1, 1, now() + ($2::text || ' milliseconds')::interval)
         ON CONFLICT (key) DO UPDATE
           SET count = CASE
             WHEN rate_limit_buckets.reset_at <= now() THEN 1
             ELSE rate_limit_buckets.count + 1
           END,
           reset_at = CASE
             WHEN rate_limit_buckets.reset_at <= now() THEN now() + ($2::text || ' milliseconds')::interval
             ELSE rate_limit_buckets.reset_at
           END
         RETURNING count, reset_at`,
        [key, String(windowMs)]
      );
      const row = rows[0];
      if (row && Number(row.count) > max) {
        const retryAfter = Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - Date.now()) / 1000));
        this.sendTooManyRequests(res, path, retryAfter);
        return;
      }
      next();
    } catch {
      this.enforceMemoryRateLimit(key, path, max, windowMs, res, next);
    }
  }

  private enforceMemoryRateLimit(
    key: string,
    path: string,
    max: number,
    windowMs: number,
    res: any,
    next: () => void
  ): void {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.start >= windowMs) {
      this.hits.set(key, { start: now, count: 1 });
    } else {
      entry.count += 1;
      if (entry.count > max) {
        const retryAfter = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
        this.sendTooManyRequests(res, path, retryAfter);
        return;
      }
    }

    if (this.hits.size > 10000) {
      for (const [k, value] of this.hits) {
        if (now - value.start >= windowMs) this.hits.delete(k);
      }
    }
    next();
  }

  private sendTooManyRequests(res: any, path: string, retryAfter: number): void {
    res
      .status(429)
      .setHeader('Retry-After', String(retryAfter))
      .setHeader('Content-Type', 'application/problem+json')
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
  }
}
