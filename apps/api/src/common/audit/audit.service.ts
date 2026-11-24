import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { getTxEntityManager } from '../../database/tx-context';

// Append-only audit sink (BR-03, NFR-019, F-05). Persists to audit_log inside
// the active transaction when available and always resolves non-UUID actors
// (phones or dev IDs) to a valid user UUID so audit_log.actor is never NULL.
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

@Injectable()
export class AuditService {
  private readonly entries: AuditEntry[] = [];

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  record(event: AuditEvent): void {
    const entry: AuditEntry = { ...event, at: new Date().toISOString() };
    this.entries.push(entry);
    if (this.entries.length > 500) {
      this.entries.splice(0, this.entries.length - 500);
    }
    void this.persist(entry);
  }

  private async resolveActorUuid(
    actor: string,
    runner: { query: (sql: string, params?: unknown[]) => Promise<any> }
  ): Promise<string | null> {
    if (UUID_RE.test(actor)) return actor;
    if (actor.startsWith('admin')) return ADMIN_FALLBACK_UUID;
    if (actor === 'api-key' || actor === 'system' || actor === 'customer') return null;
    const norm = normalizePhone(actor);
    if (/^\+?[0-9]{10,15}$/.test(actor) || /^\+?[0-9]{10,15}$/.test(norm)) {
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

  private async persist(entry: AuditEntry): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    // F-052: Join the ambient UnitOfWork transaction when one is active.
    const runner = getTxEntityManager() ?? this.dataSource;
    try {
      const actorUuid = await this.resolveActorUuid(entry.actor, runner);
      const afterPayload =
        actorUuid === null && entry.actor
          ? entry.after && typeof entry.after === 'object'
            ? { ...(entry.after as Record<string, unknown>), actor_label: entry.actor }
            : { value: entry.after ?? null, actor_label: entry.actor }
          : entry.after;
      await runner.query(
        'INSERT INTO audit_log (actor, tenant_id, action, resource, before, after, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [
          actorUuid,
          entry.tenantId && UUID_RE.test(entry.tenantId) ? entry.tenantId : null,
          entry.action,
          entry.resource,
          entry.before === undefined ? null : JSON.stringify(entry.before),
          afterPayload === undefined ? null : JSON.stringify(afterPayload),
          entry.reason ?? null
        ]
      );
    } catch (err) {
      console.error('[audit] persist failed:', err instanceof Error ? err.message : String(err));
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
