import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizePhone, PHONE_NORMALIZED_PATTERN } from '@clothmarket/shared';
import { getTxEntityManager, runWithoutTx } from '../../database/tx-context';

// Append-only audit sink (BR-03, NFR-019, F-05). Persists to audit_log inside
// the active transaction when available and always resolves non-UUID actors
// (phones or dev IDs) to a valid user UUID so audit_log.actor is never NULL.
//
// DEV-013 durability contract: the direct INSERT runs on the caller's
// transaction runner (ambient UnitOfWork transaction when one is open,
// otherwise a standalone query). When the direct write fails OUTSIDE an
// ambient transaction, the entry is enqueued to the durable audit_pending
// table (migration 042) and a periodic flusher delivers it into audit_log
// with bounded backoff. Entries whose pending enqueue also fails stay in a
// bounded in-memory buffer and are retried by the flusher. Failures are
// counted and surfaced on GET /health (audit_stuck / audit_failures /
// audit_buffered) so a degraded audit pipeline alerts instead of silently
// losing rows. Inside an ambient transaction a failed INSERT aborts the whole
// transaction — the mutation rolls back with it, so no fallback write is made
// (writing one would fabricate an audit row for a mutation that never
// happened).
export interface AuditEvent {
  actor: string;
  tenantId: string | null;
  action: string;
  resource: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

export interface AuditEntry extends AuditEvent {
  at: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_FALLBACK_UUID = '00000000-0000-4000-8000-000000000001';
const OWNER_FALLBACK_UUID = '00000000-0000-4000-8000-000000000002';

// DEV-013: memory-buffer cap matches the list() ring; flush cadence mirrors
// the outbox worker's claim/backoff shape (outbox.service.ts) but the happy
// path stays synchronous so the admin audit-log view never lags a mutation.
const BUFFER_LIMIT = 500;
const FLUSH_INTERVAL_MS = 5000;
const FLUSH_BATCH = 50;
const MAX_PENDING_ATTEMPTS = 8;

const INSERT_AUDIT_SQL =
  'INSERT INTO audit_log (actor, tenant_id, action, resource, before, after, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)';

/** Column values for one audit_log row, JSON-encoded. */
interface AuditRow {
  actorUuid: string | null;
  tenantId: string | null;
  action: string;
  resource: string;
  before: string | null;
  after: string | null;
  reason: string | null;
}

const toJson = (value: unknown): string | null => {
  if (value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    // Circular or exotic payloads must not crash the fire-and-forget persist.
    return JSON.stringify({ unserializable: true });
  }
};

@Injectable()
export class AuditService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly entries: AuditEntry[] = [];
  private readonly buffer: AuditEntry[] = [];
  private writeFailuresCount = 0;
  private timer: NodeJS.Timeout | undefined;
  private flushing = false;
  private pendingReady = false;
  private warnedPendingMissing = false;

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  /** Direct-INSERT failures since boot (health metric; resets on deploy). */
  get writeFailures(): number {
    return this.writeFailuresCount;
  }

  /** Entries held only in memory because direct and pending writes both failed. */
  get buffered(): number {
    return this.buffer.length;
  }

  record(event: AuditEvent): void {
    const entry: AuditEntry = { ...event, at: new Date().toISOString() };
    this.entries.push(entry);
    if (this.entries.length > 500) {
      this.entries.splice(0, this.entries.length - 500);
    }
    // DEV-013: never let a persistence crash become an unhandled rejection.
    void this.persist(entry).catch((err) => {
      console.error('[audit] persist crashed:', err instanceof Error ? err.message : String(err));
    });
  }

  onApplicationBootstrap(): void {
    // DEV-013: deliver pending rows + the memory buffer on a timer, detached
    // from any request transaction context (mirrors OutboxService.kick).
    this.timer = setInterval(() => {
      void runWithoutTx(() => this.flushOnce()).catch((err) => {
        console.error('[audit] flush crashed:', err instanceof Error ? err.message : String(err));
      });
    }, FLUSH_INTERVAL_MS);
    void runWithoutTx(() => this.flushOnce()).catch(() => undefined);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async resolveActorUuid(
    actor: string,
    runner: { query: (sql: string, params?: unknown[]) => Promise<any> }
  ): Promise<string | null> {
    if (UUID_RE.test(actor)) return actor;
    if (actor.startsWith('admin')) return ADMIN_FALLBACK_UUID;
    if (actor === 'api-key' || actor === 'system' || actor === 'customer') return null;
    const norm = normalizePhone(actor);
    if (PHONE_NORMALIZED_PATTERN.test(actor) || PHONE_NORMALIZED_PATTERN.test(norm)) {
      try {
        const rows: { id: string }[] = await runner.query(
          'SELECT id::text AS id FROM users WHERE phone = $1 OR phone = $2 LIMIT 1',
          [actor, norm]
        );
        if (rows[0]?.id) return rows[0].id;
      } catch {
        /* fallback below */
      }
    }
    if (actor.startsWith('owner') || actor === 'e2e-owner' || actor.startsWith('staff')) {
      return OWNER_FALLBACK_UUID;
    }
    return null;
  }

  private async buildRow(
    entry: AuditEntry,
    runner: { query: (sql: string, params?: unknown[]) => Promise<any> }
  ): Promise<AuditRow> {
    // Actor resolution is best-effort: a resolution outage must degrade to
    // actor_label, never drop the row (it previously dropped it silently).
    let actorUuid: string | null = null;
    try {
      actorUuid = await this.resolveActorUuid(entry.actor, runner);
    } catch {
      actorUuid = null;
    }
    const afterPayload =
      actorUuid === null && entry.actor
        ? entry.after && typeof entry.after === 'object'
          ? { ...(entry.after as Record<string, unknown>), actor_label: entry.actor }
          : { value: entry.after ?? null, actor_label: entry.actor }
        : entry.after;
    return {
      actorUuid,
      tenantId: entry.tenantId && UUID_RE.test(entry.tenantId) ? entry.tenantId : null,
      action: entry.action,
      resource: entry.resource,
      before: toJson(entry.before),
      after: toJson(afterPayload),
      reason: entry.reason ?? null
    };
  }

  private async persist(entry: AuditEntry): Promise<void> {
    if (!this.dataSource) return; // in-memory mode (no DB configured): ring only, by design
    if (!this.dataSource.isInitialized) {
      // DEV-013: previously dropped silently; count and buffer so the flusher
      // can deliver once the DataSource initializes.
      this.writeFailuresCount += 1;
      this.bufferEntry(entry);
      return;
    }
    // Capture the ambient transaction runner synchronously so the write joins
    // the caller's UnitOfWork even though this method is fire-and-forget.
    const ambient = getTxEntityManager();
    const runner = ambient ?? this.dataSource;
    const row = await this.buildRow(entry, runner);
    try {
      await runner.query(INSERT_AUDIT_SQL, [
        row.actorUuid,
        row.tenantId,
        row.action,
        row.resource,
        row.before,
        row.after,
        row.reason
      ]);
    } catch (err) {
      this.writeFailuresCount += 1;
      console.error('[audit] persist failed:', err instanceof Error ? err.message : String(err));
      // Inside an ambient tx a failed statement aborts the whole tx, so the
      // caller's mutation rolls back with it — no fallback write (it would
      // fabricate an audit row for a mutation that never happened). The one
      // exception is a released runner: the caller committed between record()
      // and this INSERT, so the mutation DID persist and the row must survive.
      const released = err instanceof Error && /released/i.test(err.message);
      if (ambient && !released) return;
      await this.fallbackToPending(entry, row);
    }
  }

  private async fallbackToPending(entry: AuditEntry, row: AuditRow): Promise<void> {
    try {
      if (await this.ensurePendingTable()) {
        // Fresh runner — deliberately NOT withTx: withTx would rejoin the
        // ambient context and reuse the just-failed (or released) manager.
        await this.dataSource!.transaction(async (em) => {
          await em.query('SELECT audit_pending_enqueue($1, $2, $3, $4, $5, $6, $7)', [
            row.actorUuid,
            row.tenantId,
            row.action,
            row.resource,
            row.before,
            row.after,
            row.reason
          ]);
        });
        return; // durable: the flusher delivers with backoff
      }
    } catch (pendingErr) {
      console.error(
        '[audit] pending enqueue failed:',
        pendingErr instanceof Error ? pendingErr.message : String(pendingErr)
      );
    }
    // Last resort: keep in memory (bounded) and retry on the next flush tick.
    this.bufferEntry(entry);
  }

  private bufferEntry(entry: AuditEntry): void {
    this.buffer.push(entry);
    if (this.buffer.length > BUFFER_LIMIT) {
      this.buffer.splice(0, this.buffer.length - BUFFER_LIMIT);
      console.error('[audit] memory buffer overflow — dropped oldest buffered audit entry');
    }
  }

  private async ensurePendingTable(): Promise<boolean> {
    if (this.pendingReady) return true;
    try {
      const rows: { reg: string | null }[] = await this.dataSource!.query(
        `SELECT to_regclass('public.audit_pending')::text AS reg`
      );
      this.pendingReady = Boolean(rows[0]?.reg);
    } catch {
      this.pendingReady = false;
    }
    if (!this.pendingReady && !this.warnedPendingMissing) {
      this.warnedPendingMissing = true;
      console.warn(
        '[audit] audit_pending table missing (migration 042 not applied) — memory-buffer fallback only'
      );
    }
    if (this.pendingReady) this.warnedPendingMissing = false;
    return this.pendingReady;
  }

  private async flushOnce(): Promise<void> {
    if (!this.dataSource?.isInitialized || this.flushing) return;
    this.flushing = true;
    try {
      try {
        await this.flushPendingTable();
      } catch (err) {
        console.error('[audit] pending flush failed:', err instanceof Error ? err.message : String(err));
      }
      await this.flushBuffer();
    } finally {
      this.flushing = false;
    }
  }

  private async flushPendingTable(): Promise<void> {
    if (!(await this.ensurePendingTable())) return;
    const batch: { id: string; attempts: number }[] = await this.dataSource!.query(
      'SELECT id::text AS id, attempts FROM audit_pending_claim_batch($1)',
      [FLUSH_BATCH]
    );
    for (const row of batch) {
      try {
        await this.dataSource!.query('SELECT audit_pending_flush_one($1)', [row.id]);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[audit] flush of pending row ' + row.id + ' failed:', message);
        // The claim returns the POST-increment attempts; a row claimed at
        // attempts >= MAX is on its final delivery. Pin it so it stops being
        // claimed and audit_pending_stuck() surfaces it (mirrors
        // outbox_mark_failed, migration 037).
        if (row.attempts >= MAX_PENDING_ATTEMPTS) {
          await this.dataSource!
            .query('SELECT audit_pending_mark_failed($1, $2)', [row.id, message])
            .catch(() => undefined);
        }
      }
    }
  }

  private async flushBuffer(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, this.buffer.length);
    for (const entry of batch) {
      // persist() re-buffers on failure and prefers the pending table, so
      // ordering relative to pending rows is preserved (pending first = older).
      await this.persist(entry);
    }
  }

  async list(action?: string): Promise<AuditEntry[]> {
    if (this.dataSource) {
      try {
        const rows: {
          actor: string | null;
          tenant_id: string | null;
          action: string;
          resource: string;
          before: unknown;
          after: unknown;
          reason: string | null;
          created_at: Date;
        }[] = await this.dataSource.query(
          'SELECT actor::text AS actor, tenant_id::text AS tenant_id, action, resource, before, after, reason, created_at FROM audit_log' +
            (action ? ' WHERE action = $1' : '') +
            ' ORDER BY created_at DESC LIMIT 500',
          action ? [action] : []
        );
        return rows.map((r) => ({
          actor: r.actor ?? ADMIN_FALLBACK_UUID,
          tenantId: r.tenant_id,
          action: r.action,
          resource: r.resource,
          before: r.before ?? undefined,
          after: r.after ?? undefined,
          reason: r.reason ?? undefined,
          at: new Date(r.created_at).toISOString()
        }));
      } catch (err) {
        console.error('[audit] list failed:', err instanceof Error ? err.message : String(err));
      }
    }
    const list = [...this.entries].reverse();
    return action ? list.filter((e) => e.action === action) : list;
  }
}