import { Inject, Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { logJson } from '../observability/json-log';

// H-07 / NFR-008 / F-36 / F-37: Fixed-window rate limiting backed by PostgreSQL
// (rate_limit_buckets) with in-memory fallback when no DataSource is present.
interface WindowEntry {
  start: number;
  count: number;
  // PERF-025: each entry remembers its own window so the periodic sweep can
  // prune independently of the current RATE_LIMIT_WINDOW_MS env value.
  windowMs: number;
}

// PERF-001: in-process standard-tier token bucket (capacity = max, refilled
// continuously at max/windowMs). consumedSinceFlush accumulates the delta
// pushed to rate_limit_buckets on the background sync; clampedUntil (> now)
// forces the bucket empty after a flush reports global overage.
interface Bucket {
  tokens: number;
  lastRefill: number;
  consumedSinceFlush: number;
  clampedUntil: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1): number {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.max(min, Math.trunc(parsed));
}

@Injectable()
export class RateLimitMiddleware implements NestMiddleware {
  // PERF-025: hard cap + periodic sweep so the in-memory fallback (the exact
  // path used during a DB outage) can never grow without bound.
  private static readonly MEMORY_BUCKET_HARD_CAP = 10_000;
  private static readonly MEMORY_SWEEP_INTERVAL_MS = 60_000;
  private readonly hits = new Map<string, WindowEntry>(); // strict/checkout DB-down + no-DataSource fallback
  private readonly buckets = new Map<string, Bucket>(); // PERF-001 standard-tier fast path
  // SYS3-API-002: the standard tier is a per-process token bucket reconciled
  // to the shared store every RATE_LIMIT_SYNC_MS (10s default). Under
  // multi-instance deployment each instance can admit up to its full local
  // budget inside one sync window before the shared clamp lands, so the
  // effective budget is (instances x max) for that window. Production must
  // run ONE API instance (or accept the overshoot window) until the tier is
  // moved to the shared Postgres counter path. A boot warning + runbook note
  // document this (docs/Deployment-Runbook.md §8).
  private sweepTimer: NodeJS.Timeout | undefined;
  private lastFlushAt = 0;

  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() @Inject(JwtService) private readonly jwt?: JwtService
  ) {
    // SYS3-API-002: loud single-instance assumption — the standard tier is
    // in-process and only eventually consistent across instances.
    if (process.env.NODE_ENV === 'production') {
      logJson('warn', 'RATE_LIMIT_SINGLE_INSTANCE_ASSUMPTION', {
        note: 'standard tier is per-process (delta-synced every RATE_LIMIT_SYNC_MS); run one API instance or accept the overshoot window'
      });
    }
  }

  use(req: any, res: any, next: () => void): void {
    const path: string = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (path.startsWith('/api/v1/health')) {
      next();
      return;
    }

    // PERF-025: one detached sweep timer per process, started on first traffic.
    this.ensureSweepTimer();

    // P5-B02 / PR4-01 / F-009: Route tiering
    // Strict tier for sensitive auth, registration, OTP, returns, void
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
      Boolean(path.match(/\/(orders|invoices)\/[^/]+\/void/));
    // PERF-002: checkout gets its own ceiling — one POS sale issues ~13 HTTP
    // calls and guest storefront checkout is anonymous (IP-keyed), so sharing
    // the OTP/auth 20/min strict bucket collapses under real POS load.
    // POST /pos/checkout and its idempotency probe stay in the strict tier on
    // purpose (20/min per staff identity, one call per sale): it is the only
    // rate limiter in front of the atomic POS transaction (F-007/F-033), so
    // its accounting must stay cluster-accurate per request.
    const isCheckout =
      /\/pos\/carts\/[^/]+\/checkout$/.test(path) ||
      /\/s\/[^/]+\/checkout$/.test(path);
    const tier = isCheckout ? 'checkout' : isStrict ? 'strict' : 'standard';

    // F-010: Strict finite positive integer parsing so non-numeric env vars never evaluate to NaN
    const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
    const defaultStandardMax = parsePositiveInt(process.env.RATE_LIMIT_MAX, isDevOrTest ? 5000 : 120, 1);
    const defaultStrictMax = parsePositiveInt(process.env.RATE_LIMIT_STRICT_MAX, isDevOrTest ? 5000 : 20, 1);
    const defaultCheckoutMax = parsePositiveInt(process.env.RATE_LIMIT_CHECKOUT_MAX, isDevOrTest ? 5000 : 60, 1);
    const max = tier === 'checkout' ? defaultCheckoutMax : tier === 'strict' ? defaultStrictMax : defaultStandardMax;
    const windowMs = parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000, 1000);

    // F-37: Only trust X-Forwarded-For when TRUST_PROXY=true is explicitly configured
    const trustProxy = process.env.TRUST_PROXY === 'true';
    const xff: string | undefined = trustProxy ? req.headers?.['x-forwarded-for'] : undefined;
    const ip: string =
      typeof xff === 'string' && xff
        ? xff.split(',')[0].trim()
        : (req.ip ?? req.socket?.remoteAddress ?? 'unknown');

    // PERF-002: identity-keyed buckets for authenticated traffic so tenants
    // behind one proxy IP no longer share a platform-wide bucket. Only
    // VERIFIED tokens mint identity buckets — unverified claims fall back to
    // IP (they 401 downstream anyway; trusting them would allow bucket-spray
    // bypass by rotating garbage tokens). Keys are per-identity, not
    // per-tenant: customer tokens use sub=normalized phone and elevation
    // tokens sub=phone, so the same phone across tenants shares one bucket —
    // rate-limit interference only, a known and accepted semantic.
    const identity = this.identityKeyFrom(req);
    const bucketKey = identity ? `${identity}:${tier}` : `${ip}:${tier}`;

    if (this.dataSource?.isInitialized) {
      if (tier === 'standard') {
        // PERF-001: only the strict and checkout tiers keep the per-request
        // persisted upsert for cluster-accurate accounting. The standard tier
        // uses an in-process token bucket — zero DB I/O on the request path —
        // and pushes its consumed delta to rate_limit_buckets on a background
        // sync interval, so endpoints no longer depend on DB writability and
        // no hot row serializes browse traffic.
        this.enforceInProcessTokenBucket(bucketKey, path, max, windowMs, res, next);
        // Deferred out of the request's execution via setImmediate: the flush
        // is async but its body issues the delta query synchronously when
        // invoked, so a direct call would put DB I/O back on the request path.
        setImmediate(() => void this.flushStandardDeltas(max, windowMs).catch(() => {}));
        return;
      }
      void this.enforceDbRateLimit(bucketKey, path, max, windowMs, res, next);
      return;
    }

    this.enforceMemoryRateLimit(bucketKey, path, max, windowMs, res, next);
  }

  // Stateless identity keying (HMAC verify only, no DB lookup) so the limiter
  // stays ahead of tenant resolution (app.module.ts). X-Api-Key traffic stays
  // IP-keyed: hashing an unverified key would mint fresh buckets.
  private identityKeyFrom(req: any): string | undefined {
    if (!this.jwt) return undefined;
    const auth: string | undefined = req.headers?.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return undefined;
    try {
      const payload = this.jwt.verify<{ sub?: unknown }>(auth.slice(7));
      return payload?.sub ? `u:${String(payload.sub)}` : undefined;
    } catch {
      return undefined;
    }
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

  // PERF-001: standard-tier fast path — no DB I/O on the request path.
  private enforceInProcessTokenBucket(
    key: string,
    path: string,
    max: number,
    windowMs: number,
    res: any,
    next: () => void
  ): void {
    const now = Date.now();
    let entry = this.buckets.get(key);
    if (!entry) {
      entry = { tokens: max, lastRefill: now, consumedSinceFlush: 0, clampedUntil: 0 };
      this.buckets.set(key, entry);
    }
    if (now < entry.clampedUntil) {
      this.sendTooManyRequests(res, path, Math.max(1, Math.ceil((entry.clampedUntil - now) / 1000)));
      return;
    }
    if (entry.tokens < max) {
      entry.tokens = Math.min(max, entry.tokens + ((now - entry.lastRefill) * max) / windowMs);
      entry.lastRefill = now;
    }
    if (entry.tokens < 1) {
      this.sendTooManyRequests(res, path, Math.max(1, Math.ceil(((1 - entry.tokens) * windowMs / max) / 1000)));
      return;
    }
    entry.tokens -= 1;
    entry.consumedSinceFlush += 1;
    if (this.buckets.size > 10000) {
      for (const [k, value] of this.buckets) {
        if (now - value.lastRefill >= windowMs) this.buckets.delete(k);
      }
    }
    next();
  }

  // PERF-001: background delta sync — fire-and-forget from use() (deferred via
  // setImmediate), never on the request path. Pushes each instance's consumed
  // count per standard-tier key; when the global row exceeds max the instance
  // clamps its local bucket until the global window resets, keeping
  // multi-instance deployments near the configured ceiling between syncs. A
  // failed flush never fails the request.
  private async flushStandardDeltas(max: number, windowMs: number): Promise<void> {
    const now = Date.now();
    const interval = parsePositiveInt(process.env.RATE_LIMIT_SYNC_MS, 10000, 100);
    if (now - this.lastFlushAt < interval) return;
    this.lastFlushAt = now;
    const deltas: { key: string; delta: number }[] = [];
    for (const [key, bucket] of this.buckets) {
      if (bucket.consumedSinceFlush > 0) {
        deltas.push({ key, delta: bucket.consumedSinceFlush });
        bucket.consumedSinceFlush = 0;
      } else if (now - bucket.lastRefill > windowMs && bucket.tokens >= max) {
        this.buckets.delete(key); // idle key — bounded memory (PR4-01)
      }
    }
    for (const { key, delta } of deltas) {
      const rows: { count: number; reset_at: Date }[] | undefined = await this.dataSource!
        .query(
          `INSERT INTO rate_limit_buckets (key, count, reset_at)
           VALUES ($1, $3, now() + ($2::text || ' milliseconds')::interval)
           ON CONFLICT (key) DO UPDATE SET
             count = CASE WHEN rate_limit_buckets.reset_at <= now() THEN $3
                          ELSE rate_limit_buckets.count + $3 END,
             reset_at = CASE WHEN rate_limit_buckets.reset_at <= now()
                             THEN now() + ($2::text || ' milliseconds')::interval
                             ELSE rate_limit_buckets.reset_at END
           RETURNING count, reset_at`,
          [key, String(windowMs), String(delta)]
        )
        .catch(() => undefined);
      const row = rows?.[0];
      const bucket = this.buckets.get(key);
      if (bucket && row && Number(row.count) > max) {
        bucket.tokens = 0;
        bucket.clampedUntil = new Date(row.reset_at).getTime();
      }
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
    if (!entry || now - entry.start >= entry.windowMs) {
      // PERF-025: hard cap — evict the least-recently-used key before inserting.
      if (!entry && this.hits.size >= RateLimitMiddleware.MEMORY_BUCKET_HARD_CAP) {
        const lruKey = this.hits.keys().next().value as string | undefined;
        if (lruKey !== undefined) this.hits.delete(lruKey);
      }
      this.hits.set(key, { start: now, count: 1, windowMs });
    } else {
      entry.count += 1;
      // Map iteration order is insertion order: delete+set refreshes recency
      // so an active key is never the LRU victim.
      this.hits.delete(key);
      this.hits.set(key, entry);
      if (entry.count > max) {
        const retryAfter = Math.max(1, Math.ceil((entry.start + entry.windowMs - now) / 1000));
        this.sendTooManyRequests(res, path, retryAfter);
        return;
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

  /** PERF-025: live in-memory bucket count (observability + tests). */
  get memoryBucketCount(): number {
    return this.hits.size;
  }

  /** PERF-025: drop expired in-memory buckets; returns number removed. */
  pruneMemoryBuckets(): number {
    const now = Date.now();
    let removed = 0;
    for (const [k, value] of this.hits) {
      if (now - value.start >= value.windowMs) {
        this.hits.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.pruneMemoryBuckets();
      if (this.dataSource?.isInitialized) {
        void this.pruneExpiredBuckets().catch(() => undefined);
      }
    }, RateLimitMiddleware.MEMORY_SWEEP_INTERVAL_MS);
    // Detached: the sweep must never hold the process open (the middleware has
    // no shutdown hook, so an unref'd interval is the safe choice).
    this.sweepTimer.unref();
  }
}
