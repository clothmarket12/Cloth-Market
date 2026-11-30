import {
  HttpException,
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizePhone, PHONE_NORMALIZED_PATTERN } from '@clothmarket/shared';
import { getTxEntityManager, getTxOutcome, runWithoutTx } from '../../database/tx-context';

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
  /** Joined user display (name + phone) for the console's actor cell. */
  actorLabel?: string | null;
  /** Joined tenant name (platform-wide rows are null). */
  tenantName?: string | null;
}

// adm-15 (6.46): server-side audit filters. Fields map 1:1 to the query DTO.
export interface AuditListFilters {
  action?: string;
  actor?: string;
  tenantId?: string;
  /** Inclusive lower bound (ISO 8601). */
  from?: string;
  /** Inclusive upper bound (ISO 8601). */
  to?: string;
}

export interface AuditListPage {
  rows: AuditEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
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
  // adm-15: monotonic insertion order for the in-memory ring so the fallback
  // keyset cursor is stable when many entries share the same millisecond.
  private memorySeq = 0;
  private readonly memoryOrder = new WeakMap<AuditEntry, number>();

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
    this.memoryOrder.set(entry, ++this.memorySeq);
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
      // fabricate an audit row for a mutation that never happened).
      if (!ambient) {
        await this.fallbackToPending(entry, row);
        return;
      }
      // AUD-C4-016: a released runner is ALSO produced after a ROLLBACK, so
      // "released" no longer implies "committed". Consult the transaction's
      // recorded outcome: fall back to audit_pending only when it actually
      // committed; drop the row when it rolled back (or the outcome is
      // unknown, e.g. a non-withTx runner).
      const released = err instanceof Error && /released/i.test(err.message);
      if (!released) return;
      const outcome = getTxOutcome(ambient);
      if (!outcome) return;
      if ((await outcome) !== 'committed') return;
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

  // Backwards-compatible wrapper (no in-tree caller; kept for embedders).
  async list(action?: string): Promise<AuditEntry[]> {
    const page = await this.listPage({ action }, 500);
    return page.rows;
  }

  /**
   * adm-15 (6.46): filtered, keyset-paginated audit listing. Cursor is an
   * opaque base64url JSON payload — `{t,i}` for the DB (created_at + bigint
   * id) or `{m}` for the in-memory ring (insertion sequence). Order is always
   * (created_at DESC, id DESC).
   */
  async listPage(filters: AuditListFilters = {}, limit = 100, cursor?: string): Promise<AuditListPage> {
    const size = Math.min(500, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 100));
    if (this.dataSource) {
      try {
        return await this.listPageFromDb(filters, size, cursor);
      } catch (err) {
        if (err instanceof HttpException) throw err;
        // Same degradation as the old list(): a DB outage falls back to the
        // in-memory ring so the console still renders instead of erroring.
        console.error('[audit] listPage failed:', err instanceof Error ? err.message : String(err));
      }
    }
    return this.listPageFromMemory(filters, size, cursor);
  }

  /** adm-15: total row count with the same filters (cursor excluded). */
  async count(filters: AuditListFilters = {}): Promise<number> {
    if (this.dataSource) {
      try {
        const { whereSql, params } = this.buildFilterSql(filters);
        const rows: { n: string }[] = await this.dataSource.query(
          'SELECT count(*)::bigint AS n FROM audit_log a ' + whereSql,
          params
        );
        return Number(rows?.[0]?.n ?? 0);
      } catch (err) {
        console.error('[audit] count failed:', err instanceof Error ? err.message : String(err));
      }
    }
    return this.matchMemory(filters).length;
  }

  private buildFilterSql(filters: AuditListFilters): { whereSql: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.action) {
      params.push(filters.action);
      where.push('a.action = $' + params.length);
    }
    if (filters.actor) {
      params.push(filters.actor);
      where.push('a.actor = $' + params.length + '::uuid');
    }
    if (filters.tenantId) {
      params.push(filters.tenantId);
      where.push('a.tenant_id = $' + params.length + '::uuid');
    }
    if (filters.from) {
      params.push(filters.from);
      where.push('a.created_at >= $' + params.length + '::timestamptz');
    }
    if (filters.to) {
      params.push(filters.to);
      where.push('a.created_at <= $' + params.length + '::timestamptz');
    }
    return { whereSql: where.length > 0 ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  private async listPageFromDb(filters: AuditListFilters, size: number, cursor?: string): Promise<AuditListPage> {
    const { whereSql, params } = this.buildFilterSql(filters);
    const where = whereSql ? [whereSql.slice('WHERE '.length)] : [];
    if (cursor) {
      const decoded = this.decodeCursor(cursor);
      if (!decoded || typeof decoded.t !== 'string' || typeof decoded.i !== 'string') {
        throw new HttpException({ code: 'VALIDATION_ERROR', message: 'Invalid cursor' }, 400);
      }
      params.push(decoded.t);
      const tsIdx = params.length;
      params.push(decoded.i);
      where.push('(a.created_at, a.id) < ($' + tsIdx + '::timestamptz, $' + (tsIdx + 1) + '::bigint)');
    }
    params.push(size + 1);
    const limitIdx = params.length;
    const rows: {
      id: string;
      actor: string | null;
      tenant_id: string | null;
      action: string;
      resource: string;
      before: unknown;
      after: unknown;
      reason: string | null;
      created_at: Date;
      actor_name: string | null;
      actor_phone: string | null;
      tenant_name: string | null;
    }[] = await this.dataSource!.query(
      `SELECT a.id::text AS id, a.actor::text AS actor, a.tenant_id::text AS tenant_id,
              a.action, a.resource, a.before, a.after, a.reason, a.created_at,
              u.name AS actor_name, u.phone AS actor_phone, t.name AS tenant_name
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor
         LEFT JOIN tenants t ON t.id = a.tenant_id
        ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $${limitIdx}`,
      params
    );
    const hasMore = rows.length > size;
    const pageRows = hasMore ? rows.slice(0, size) : rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last ? this.encodeCursor({ t: new Date(last.created_at).toISOString(), i: last.id }) : null;
    const totalRows: { n: string }[] = await this.dataSource!.query(
      'SELECT count(*)::bigint AS n FROM audit_log a ' + whereSql,
      this.buildFilterSql(filters).params
    );
    return {
      rows: pageRows.map((r) => ({
        actor: r.actor ?? ADMIN_FALLBACK_UUID,
        tenantId: r.tenant_id,
        action: r.action,
        resource: r.resource,
        before: r.before ?? undefined,
        after: r.after ?? undefined,
        reason: r.reason ?? undefined,
        at: new Date(r.created_at).toISOString(),
        actorLabel:
          r.actor_name != null
            ? r.actor_phone
              ? r.actor_name + ' · ' + r.actor_phone
              : r.actor_name
            : null,
        tenantName: r.tenant_name ?? null
      })),
      nextCursor,
      hasMore,
      total: Number(totalRows?.[0]?.n ?? 0)
    };
  }

  private matchMemory(filters: AuditListFilters): AuditEntry[] {
    const fromMs = filters.from ? Date.parse(filters.from) : null;
    const toMs = filters.to ? Date.parse(filters.to) : null;
    return [...this.entries]
      .reverse()
      .filter((e) => {
        if (filters.action && e.action !== filters.action) return false;
        if (filters.actor && e.actor !== filters.actor) return false;
        if (filters.tenantId && e.tenantId !== filters.tenantId) return false;
        const atMs = Date.parse(e.at);
        if (fromMs !== null && !Number.isNaN(fromMs) && atMs < fromMs) return false;
        if (toMs !== null && !Number.isNaN(toMs) && atMs > toMs) return false;
        return true;
      });
  }

  private listPageFromMemory(filters: AuditListFilters, size: number, cursor?: string): AuditListPage {
    const filtered = this.matchMemory(filters);
    const total = filtered.length;
    let start = 0;
    if (cursor) {
      const decoded = this.decodeCursor(cursor);
      if (decoded && typeof decoded.m === 'number') {
        const m = decoded.m;
        start = filtered.findIndex((e) => (this.memoryOrder.get(e) ?? 0) < m);
        if (start < 0) start = total;
      }
    }
    const pageRows = filtered.slice(start, start + size);
    const hasMore = start + size < total;
    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? this.encodeCursor({ m: this.memoryOrder.get(last) ?? 0 }) : null;
    return { rows: pageRows, nextCursor, hasMore, total };
  }

  private encodeCursor(payload: { t?: string; i?: string; m?: number }): string {
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  }

  private decodeCursor(cursor: string): { t?: string; i?: string; m?: number } | null {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
        t?: unknown;
        i?: unknown;
        m?: unknown;
      };
      return {
        t: typeof parsed.t === 'string' ? parsed.t : undefined,
        i: typeof parsed.i === 'string' ? parsed.i : undefined,
        m: typeof parsed.m === 'number' ? parsed.m : undefined
      };
    } catch {
      return null;
    }
  }
}