// ARCH-008 (6.1) admin.service.ts split: audit half.
// Outbox observability/retry + retention pass + streamed audit CSV export.
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService, type AuditEntry, type AuditListFilters } from '../../common/audit/audit.service';
import { csvLines, exportRowCap, type ExportColumn } from '../reports/sales-export';
import { AdminShopService } from './admin-shop.service';

@Injectable()
export class AdminAuditService {
  private static readonly AUDIT_CSV_COLUMNS = [
    { key: 'at', label: 'at' },
    { key: 'actor', label: 'actor' },
    { key: 'tenant_id', label: 'tenant_id' },
    { key: 'action', label: 'action' },
    { key: 'resource', label: 'resource' },
    { key: 'reason', label: 'reason' }
  ];

  constructor(
    private readonly audit: AuditService,
    private readonly shops: AdminShopService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}


async retryOutbox(id: string): Promise<{ retried: boolean }> {
    if (!this.dataSource) return { retried: true };
    const rows: { ok: boolean }[] = await this.dataSource.query(
      'SELECT outbox_retry($1::uuid) AS ok',
      [id]
    );
    if (!rows[0]?.ok) {
      throw new HttpException({ code: 'OUTBOX_NOT_FOUND', message: 'Outbox event not found' }, 404);
    }
    return { retried: true };
  }

async outboxStats(): Promise<{ status: string; n: number }[]> {
    if (!this.dataSource) return [];
    const rows: { status: string; n: string }[] = await this.dataSource.query(
      'SELECT status, n::bigint AS n FROM outbox_stats()'
    );
    return rows.map((r) => ({ status: r.status, n: Number(r.n) }));
  }

async outboxRecent(limit = 50): Promise<Record<string, unknown>[]> {
    if (!this.dataSource) return [];
    return this.dataSource.query('SELECT * FROM outbox_recent($1)', [limit]);
  }

async outboxStuck(olderThanMinutes = 5): Promise<number> {
    if (!this.dataSource) return 0;
    const rows: { n: string }[] = await this.dataSource.query('SELECT outbox_stuck($1) AS n', [olderThanMinutes]);
    return Number(rows?.[0]?.n ?? 0);
  }

async runRetentionPass(): Promise<{ outbox: number; notifications: number; audit: number; auth: number; carts: number }> {
    if (!this.dataSource) return { outbox: 0, notifications: 0, audit: 0, auth: 0, carts: 0 };
    const outbox = await this.dataSource.query('SELECT prune_outbox_events() AS n');
    const notifications = await this.dataSource.query('SELECT prune_read_notifications() AS n');
    // SYS2-DB-005: terminal POS carts ('completed'/'expired') were never
    // pruned; each sale left a permanent jsonb-heavy row. 063 only flips
    // stale open/held carts to 'expired'. 90 days mirrors the outbox window.
    const carts = await this.dataSource.query('SELECT pos_prune_terminal_carts() AS n');
    // adm-19 (6.48): the audit window is a typed platform setting. The default
    // (730 days) preserves the BR-03 two-year rule from migration 058.
    const days = this.parseRetentionDays(await this.shops.getPlatformSettingValue('audit.retention_days'));
    const audit = await this.dataSource.query('SELECT prune_audit_log(make_interval(days => $1)) AS n', [days]);
    // SYS-DB-004: refresh_sessions / elevation_tokens / otp_challenges /
    // otp_rate_windows grew unbounded because their pruners had no production
    // caller. Run them in the same retention pass (prune_expired_auth_tokens
    // returns a per-table jsonb; prune_rate_limit_buckets removes stale
    // rate-limit buckets that expire between windows).
    const authRows: { n: unknown }[] = await this.dataSource.query('SELECT prune_expired_auth_tokens() AS n');
    const bucketRows: { n: unknown }[] = await this.dataSource.query('SELECT prune_rate_limit_buckets() AS n');
    const authResult = authRows?.[0]?.n;
    const auth = Object.values((authResult && typeof authResult === 'object' ? authResult : {}) as Record<string, number>)
      .reduce((sum, v) => sum + (Number(v) || 0), 0) + Number(bucketRows?.[0]?.n ?? 0);
    return {
      outbox: Number(outbox?.[0]?.n ?? 0),
      notifications: Number(notifications?.[0]?.n ?? 0),
      audit: Number(audit?.[0]?.n ?? 0),
      auth,
      carts: Number(carts?.[0]?.n ?? 0)
    };
  }

private parseRetentionDays(raw: string): number {
    const n = Number.parseInt(raw, 10);
    return Number.isInteger(n) && n >= 30 && n <= 3650 ? n : 730;
  }

async auditCsvStream(filters: AuditListFilters): Promise<{ total: number; lines: AsyncIterable<string> }> {
    const total = await this.audit.count(filters);
    const cap = exportRowCap();
    if (total > cap) {
      throw new HttpException(
        {
          code: 'REPORT_TOO_LARGE',
          message: `Audit log has ${total} rows; the export limit is ${cap}. Narrow the filters.`
        },
        400
      );
    }
    return { total, lines: this.buildAuditCsvLines(filters, total) };
  }

private async *buildAuditCsvLines(filters: AuditListFilters, total: number): AsyncIterable<string> {
    yield* csvLines(AdminAuditService.AUDIT_CSV_COLUMNS, this.auditCsvRows(filters));
    yield 'TOTAL,' + total + '\r\n';
  }

private async *auditCsvRows(filters: AuditListFilters): AsyncIterable<Record<string, string>> {
    let cursor: string | null = null;
    do {
      const page = await this.audit.listPage(filters, 500, cursor ?? undefined);
      for (const r of page.rows as AuditEntry[]) {
        yield {
          at: r.at,
          actor: r.actor ?? '',
          tenant_id: r.tenantId ?? '',
          action: r.action,
          resource: r.resource,
          reason: r.reason ?? ''
        };
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

buildAuditCsv(
    rows: { at: string; actor?: string | null; tenantId?: string | null; action: string; resource: string; reason?: string | null }[]
  ): string {
    const field = (v: string): string => {
      // CSV formula-injection guard (cycle-1 hardening): neutralize cells
      // that spreadsheet apps would otherwise execute as formulas.
      const safe = v.length > 0 && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
      return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    };
    const lines = ['at,actor,tenant_id,action,resource,reason'];
    for (const r of rows) {
      lines.push([r.at, r.actor ?? '', r.tenantId ?? '', r.action, r.resource, r.reason ?? ''].map(field).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }
}
