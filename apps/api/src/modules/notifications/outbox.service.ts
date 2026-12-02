import { Inject, Injectable, Optional, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { runWithoutTx } from '../../database/tx-context';
import { captureBackgroundError } from '../../common/observability/sentry';

export interface OutboxEvent {
  id: string;
  tenant_id: string | null;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export type OutboxHandler = (event: OutboxEvent) => Promise<void>;

const POLL_MS = 1500;
// SYS-PERF-012: an idle queue backs off exponentially instead of opening a
// claim transaction every POLL_MS forever. Empty polls double the interval up
// to MAX_IDLE_MS; an enqueue/settle kick() resets it to the base and polls
// immediately, so latency for real traffic is unchanged.
const MAX_IDLE_MS = 30_000;
const BATCH_SIZE = 25;
// PERF-005: hard cap on in-flight deliveries per instance. A webhook
// handler can block ~10s (fetch timeout) plus DNS; unbounded, the 1.5s
// tick accumulates ~10s/1.5s * 25 ~= 175 concurrent handlers and starves
// the pg pool (PERF-006). 10 is the low end of the audit's 10-20 range
// and fits inside the unconfigured 10-connection pool default.
export const MAX_CONCURRENT_DELIVERIES = 10;
// Must comfortably exceed the longest single handler attempt (webhook fetch
// timeout is 10s) so an in-flight event is never re-claimed while the worker
// is healthy. Matches the claim_batch attempts cap (attempts < MAX_ATTEMPTS)
// in migration 033.
const STALE_AFTER_SECONDS = 300;
// Since migration 033, `attempts` counts FAILED attempts (incremented by
// outbox_mark_retry, not by the claim), so a row is claimable at attempts
// 0..MAX_ATTEMPTS-1 and the give-up predicate in processBatch must compare
// `event.attempts + 1` (the failure currently being handled) to MAX_ATTEMPTS.
const MAX_ATTEMPTS = 8;
const RETRY_BASE_SECONDS = 5;
const RETRY_MAX_SECONDS = 600;

/**
 * Postgres-backed outbox worker (Architecture.md §4, migration 019).
 *
 * - `enqueue` runs inside the caller's existing transaction, so an event is
 *   committed atomically with the business write that produced it.
 * - A polling worker claims batches through the SECURITY DEFINER functions
 *   (they bypass tenant RLS, which is fail-closed for the app role) and hands
 *   each row to the registered handler for its kind. Batches are processed
 *   DETACHED from the poll loop, and a failed attempt is re-queued with a
 *   backoff delay via next_attempt_at — so a slow endpoint never blocks the
 *   queue.
 * - `kick()` triggers an immediate poll so low-latency paths (webhooks) are
 *   not gated on the interval.
 * - Deliveries are bounded by MAX_CONCURRENT_DELIVERIES (PERF-005): each
 *   poll claims only the free capacity, so a slow webhook receiver can
 *   never accumulate unbounded in-flight handlers or starve the pg pool.
 *   Per-endpoint pacing remains a follow-up: one slow receiver can still
 *   occupy all slots for its blocking window, but the burst is capped.
 *
 * Redis/BullMQ can replace this implementation later without touching the
 * enqueue contract.
 */
@Injectable()
export class OutboxService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly handlers = new Map<string, OutboxHandler>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  // SYS-PERF-012: consecutive empty claims and the earliest time the next
  // claim may run (setInterval keeps ticking, but pollOnce returns before
  // touching the DB until nextClaimAt elapses).
  private idlePolls = 0;
  private nextClaimAt = 0;

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  registerHandler(kind: string, handler: OutboxHandler): void {
    this.handlers.set(kind, handler);
  }

  /** Enqueue inside the caller's transaction (joins the ambient tx). */
  async enqueue(
    em: EntityManager,
    kind: string,
    tenantId: string | null,
    payload: Record<string, unknown>
  ): Promise<void> {
    await em.query('INSERT INTO outbox_events (tenant_id, kind, payload) VALUES ($1, $2, $3)', [
      tenantId,
      kind,
      JSON.stringify(payload)
    ]);
  }

  /**
   * Trigger an immediate poll (no-op if a poll is already running).
   *
   * Kicked calls often run while the enqueuer's transaction is still open
   * (e.g. `notifications.send` inside a POS checkout). The poll and its
   * handlers must run OUTSIDE that ambient transaction, otherwise every
   * handler's `withTx` joins the caller's EntityManager and throws
   * "query runner was already released" once the caller commits.
   */
  kick(): void {
    if (this.stopped) return;
    // SYS-PERF-012: a kick (new enqueue or a settled batch) means there is
    // likely work — reset the idle backoff so the immediate poll proceeds.
    this.idlePolls = 0;
    this.nextClaimAt = 0;
    void runWithoutTx(() => this.pollOnce());
  }

  onApplicationBootstrap(): void {
    this.kick();
    // SYS-PERF-012: the fixed tick must NOT go through kick() (which resets the
    // idle backoff and would poll every POLL_MS regardless). It calls pollOnce
    // directly, which returns early while nextClaimAt is in the future; only an
    // enqueue/settle kick() resets the backoff.
    this.timer = setInterval(() => {
      void runWithoutTx(() => this.pollOnce());
    }, POLL_MS);
  }

  // PERF-018: in-flight batches are tracked so shutdown can await them
  // (bounded), instead of aborting mid-delivery on every deploy.
  private readonly inFlight = new Set<Promise<void>>();

  // PERF-005: events whose handler promise is pending. pollOnce claims at
  // most MAX_CONCURRENT_DELIVERIES minus this counter, so a slow receiver
  // can never accumulate unbounded in-flight handlers or exhaust the pool.
  private activeDeliveries = 0;

  // PERF-005: set once shutdown begins so a batch settling during the drain
  // cannot kick a fresh poll that would exit mid-delivery (PERF-018 strict).
  private stopped = false;

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.inFlight.size === 0) return;
    console.log(`[outbox] draining ${this.inFlight.size} in-flight batch(es) on shutdown…`);
    const deadline = new Promise<void>((resolve) => setTimeout(resolve, 10_000));
    const draining = Promise.allSettled([...this.inFlight]).then(() => undefined);
    await Promise.race([draining, deadline]);
    if (this.inFlight.size > 0) {
      console.warn(`[outbox] shutdown deadline reached with ${this.inFlight.size} batch(es) still in flight — requeued by outbox_requeue_stale`);
    }
  }

  private async pollOnce(): Promise<void> {
    if (!this.dataSource || this.running || this.stopped) return;
    // SYS-PERF-012: idle backoff — skip the whole claim transaction while the
    // queue has been empty; kick() resets this.
    if (Date.now() < this.nextClaimAt) return;
    this.running = true;
    try {
      // PERF-005: claim only the free part of the delivery budget.
      const free = Math.max(0, MAX_CONCURRENT_DELIVERIES - this.activeDeliveries);
      // Semaphore full: the next tick retries. outbox_requeue_stale is
      // delayed at most one slow batch (~10s) by this early return — negligible
      // against STALE_AFTER_SECONDS=300 — so do not "fix" it to run anyway.
      if (free === 0) return;
      const batch = await this.claim(Math.min(BATCH_SIZE, free));
      if (batch.length === 0) {
        // SYS-PERF-012: no work — back off (2x per empty poll, capped). The
        // setInterval tick is still cheap, but no DB transaction runs until
        // nextClaimAt, so an idle queue no longer wakes the database 40x/min
        // per replica.
        this.idlePolls += 1;
        this.nextClaimAt = Date.now() + Math.min(MAX_IDLE_MS, POLL_MS * 2 ** this.idlePolls);
      } else {
        this.idlePolls = 0;
        this.nextClaimAt = 0;
      }
      if (batch.length > 0) {
        // Process detached: the poll loop must keep ticking every POLL_MS so
        // the queue keeps draining while slow handlers (webhook fetches) are
        // still in flight. Retried events are only claimable again once their
        // next_attempt_at delay elapses, and rows stuck in 'processing' are
        // recovered by outbox_requeue_stale (STALE_AFTER_SECONDS).
        this.activeDeliveries += batch.length;
        const run = this.processBatch(batch)
          .finally(() => this.inFlight.delete(run))
          .finally(() => {
            // Re-poll as soon as this batch settles: the 1.5s tick alone
            // would leave freed capacity idle and throttle fast kinds
            // (email/sms) behind one slow webhook batch.
            this.kick();
          });
        this.inFlight.add(run);
      }
    } catch (err) {
      // SYS4-OPS-001: background failures must reach Sentry + the redacted
      // JSON log, not a plain console.error that bypasses both.
      captureBackgroundError(err, { component: 'outbox', phase: 'poll' });
    } finally {
      this.running = false;
    }
  }

  private async processBatch(batch: OutboxEvent[]): Promise<void> {
    await Promise.allSettled(
      batch.map(async (event) => {
        try {
          const handler = this.handlers.get(event.kind);
          try {
            if (!handler) throw new Error('No handler registered for kind: ' + event.kind);
            await handler(event);
            await this.dataSource!.query('SELECT outbox_mark_done($1)', [event.id]);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            // DB-003: claim returns the PRE-increment attempts (migration 033
            // counts failed attempts, not claims), so a row claimed at
            // attempts = 7 is on its 8th and final delivery attempt. Migration
            // 037 also flips outbox_mark_retry to 'failed' inside one UPDATE
            // when the increment reaches the cap, so a stale predicate here can
            // never again strand a row as 'pending' with attempts >= 8.
            if (event.attempts + 1 >= MAX_ATTEMPTS) {
              // SYS4-OPS-001: retry exhaustion is a terminal failure — ship it
              // to Sentry + the redacted JSON log with its delivery context.
              captureBackgroundError(new Error(message), {
                component: 'outbox',
                phase: 'give-up',
                kind: event.kind,
                attempts: event.attempts + 1
              });
              await this.dataSource!.query('SELECT outbox_mark_failed($1, $2)', [event.id, message]);
            } else {
              const delay = Math.round(Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** (event.attempts - 1)));
              await this.dataSource!.query('SELECT outbox_mark_retry($1, $2, $3)', [event.id, delay, message]);
            }
          }
        } finally {
          // PERF-005: release the delivery slot exactly once per event.
          this.activeDeliveries -= 1;
        }
      })
    );
  }

  private async claim(max: number): Promise<OutboxEvent[]> {
    // Use a dedicated transaction (never withTx): claiming must happen on its
    // own connection so it only sees committed events from other sessions.
    // max is the free delivery budget (PERF-005), so a claim never takes
    // more events than the worker can service concurrently.
    return this.dataSource!.transaction(async (em) => {
      await em.query('SELECT outbox_requeue_stale($1)', [STALE_AFTER_SECONDS]);
      return em.query('SELECT id, tenant_id, kind, payload, attempts FROM outbox_claim_batch($1)', [max]);
    });
  }
}
