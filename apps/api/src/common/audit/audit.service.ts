import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

// Append-only audit sink (BR-03, NFR-019). With a database, events persist to
// the audit_log table (migration 001) and the admin endpoint reads from it;
// without one, an in-memory ring buffer serves development.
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

  // Fire-and-forget: the audit sink must never break the business flow.
  private async persist(entry: AuditEntry): Promise<void> {
    if (!this.dataSource) return;
    try {
      await this.dataSource.query(
        'INSERT INTO audit_log (actor, tenant_id, action, resource, before, after, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [
          UUID_RE.test(entry.actor) ? entry.actor : null,
          entry.tenantId,
          entry.action,
          entry.resource,
          entry.before === undefined ? null : JSON.stringify(entry.before),
          entry.after === undefined ? null : JSON.stringify(entry.after),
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
          'SELECT actor, tenant_id, action, resource, before, after, reason, created_at FROM audit_log' +
            (action ? ' WHERE action = $1' : '') +
            ' ORDER BY created_at DESC LIMIT 500',
          action ? [action] : []
        );
        return rows.map((r) => ({
          actor: r.actor ?? 'system',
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
