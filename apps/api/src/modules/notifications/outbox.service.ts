import { Inject, Injectable, Optional, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { runWithoutTx } from '../../database/tx-context';

export interface OutboxEvent {
  id: string;
  tenant_id: string | null;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export type OutboxHandler = (event: OutboxEvent) => Promise<void>;

const POLL_MS = 1500;
const BATCH_SIZE = 25;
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
 *
 * Redis/BullMQ can replace this implementation later without touching the
 * enqueue contract.
 */
@Injectable()
export class OutboxService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly handlers = new Map<string, OutboxHandler>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;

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
    void runWithoutTx(() => this.pollOnce());
  }

  onApplicationBootstrap(): void {
    this.kick();
    this.timer = setInterval(() => this.kick(), POLL_MS);
  }

  // PERF-018: in-flight batches are tracked so shutdown can await them
  // (bounded), instead of aborting mid-delivery on every deploy.
  private readonly inFlight = new Set<Promise<void>>();

  async onApplicationShutdown(): Promise<void> {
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
    if (!this.dataSource || this.running) return;
    this.running = true;
    try {
      const batch = await this.claim();
      if (batch.length > 0) {
        // Process detached: the poll loop must keep ticking every POLL_MS so
        // the queue keeps draining while slow handlers (webhook fetches) are
        // still in flight. Retried events are only claimable again once their
        // next_attempt_at delay elapses, and rows stuck in 'processing' are
        // recovered by outbox_requeue_stale (STALE_AFTER_SECONDS).
        const run = this.processBatch(batch).finally(() => this.inFlight.delete(run));
        this.inFlight.add(run);
      }
    } catch (err) {
      console.error('[outbox] poll failed:', err instanceof Error ? err.message : String(err));
    } finally {
      this.running = false;
    }
  }

  private async processBatch(batch: OutboxEvent[]): Promise<void> {
    await Promise.allSettled(
      batch.map(async (event) => {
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
            console.error('[outbox] giving up after ' + (event.attempts + 1) + ' attempts:', event.kind, message);
            await this.dataSource!.query('SELECT outbox_mark_failed($1, $2)', [event.id, message]);
          } else {
            const delay = Math.round(Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** (event.attempts - 1)));
            await this.dataSource!.query('SELECT outbox_mark_retry($1, $2, $3)', [event.id, delay, message]);
          }
        }
      })
    );
  }

  private async claim(): Promise<OutboxEvent[]> {
    // Use a dedicated transaction (never withTx): claiming must happen on its
    // own connection so it only sees committed events from other sessions.
    return this.dataSource!.transaction(async (em) => {
      await em.query('SELECT outbox_requeue_stale($1)', [STALE_AFTER_SECONDS]);
      return em.query('SELECT id, tenant_id, kind, payload, attempts FROM outbox_claim_batch($1)', [
        BATCH_SIZE
      ]);
    });
  }
}
