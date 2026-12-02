import { Inject, Injectable, Optional, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { captureBackgroundError } from '../../common/observability/sentry';

// PERF-016 (Phase 4 item 4.13): keeps notifications bounded via
// prune_notifications() (migration 055). House background-loop pattern
// (DunningSchedulerService): env-gated so dev, CI and tests keep today's
// behavior unless opted in.
const DEFAULT_INTERVAL_HOURS = 24;
const MAX_INTERVAL_HOURS = 168;

function parseIntervalHours(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_INTERVAL_HOURS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL_HOURS) {
    console.warn(`[notifications-retention] invalid NOTIFICATIONS_RETENTION_INTERVAL_HOURS "${raw}" — using default ${DEFAULT_INTERVAL_HOURS}h`);
    return DEFAULT_INTERVAL_HOURS;
  }
  return n;
}

@Injectable()
export class NotificationsRetentionSchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly audit: AuditService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NOTIFICATIONS_RETENTION_ENABLED !== 'true' || !this.dataSource) return;
    void this.runOnce();
    const intervalMs = parseIntervalHours(process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS) * 3_600_000;
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<{ deleted: number } | null> {
    if (this.running || !this.dataSource) return null;
    this.running = true;
    try {
      const rows: { prune_notifications: number }[] =
        await this.dataSource.query('SELECT prune_notifications()');
      const deleted = Number(rows?.[0]?.prune_notifications ?? 0);
      this.audit.record({
        actor: 'system',
        tenantId: null,
        action: 'notifications.retention_run',
        resource: 'notifications',
        after: { deleted, scheduled: true }
      });
      if (deleted > 0) console.log(`[notifications-retention] pruned ${deleted} notification(s)`);
      return { deleted };
    } catch (err) {
      captureBackgroundError(err, { scheduler: 'notifications_retention' });
      return null;
    } finally {
      this.running = false;
    }
  }
}
