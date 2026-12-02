import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { logJson } from '../../common/observability/json-log';
import { AdminService } from './admin.service';
import { captureBackgroundError } from '../../common/observability/sentry';

// DB-019 (Phase 4 item 4.21): scheduled retention pass over the append-only
// tables — terminal outbox rows (done 7d, failed 90d), read notifications 12m
// (SRS §7.3) and audit_log rows past the BR-03 2-year window. Mirrors the
// house background-loop pattern (DunningSchedulerService): env-gated off by
// default so dev, CI and tests keep today's behavior unless opted in.
const DEFAULT_INTERVAL_HOURS = 24;
const MAX_INTERVAL_HOURS = 168; // 1 week; Node's 2^31-1 ms cap is ~24.8 days

function parseIntervalHours(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_INTERVAL_HOURS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL_HOURS) {
    logJson('warn', '[retention] invalid RETENTION_SCHEDULER_INTERVAL_HOURS', {
      raw,
      fallbackHours: DEFAULT_INTERVAL_HOURS
    });
    return DEFAULT_INTERVAL_HOURS;
  }
  return n;
}

@Injectable()
export class RetentionSchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.RETENTION_SCHEDULER_ENABLED !== 'true') return;
    // Converge immediately on boot (restarts catch up missed passes), then
    // run on the configured interval.
    void this.runOnce();
    const intervalMs = parseIntervalHours(process.env.RETENTION_SCHEDULER_INTERVAL_HOURS) * 3_600_000;
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One retention pass. Public so tests (and a future admin trigger) can call
   * it directly. Never throws: the interval callback must survive transient
   * DB outages and retry on the next tick; failures are logged as the
   * alerting signal.
   */
  async runOnce(): Promise<{ outbox: number; notifications: number; audit: number; auth: number; carts: number } | null> {
    if (this.running) return null; // single-flight: a slow pass must not pile up
    this.running = true;
    try {
      const result = await this.admin.runRetentionPass();
      this.audit.record({
        actor: 'system',
        tenantId: null,
        action: 'admin.maintenance.retention_pass',
        resource: 'maintenance/retention',
        after: { ...result, scheduled: true }
      });
      if (result.outbox > 0 || result.notifications > 0 || result.audit > 0 || result.auth > 0 || result.carts > 0) {
        logJson('info', '[retention] scheduled pass', {
          outbox: result.outbox,
          notifications: result.notifications,
          audit: result.audit,
          auth: result.auth,
          carts: result.carts
        });
      }
      return result;
    } catch (err) {
      captureBackgroundError(err, { scheduler: 'retention' });
      return null;
    } finally {
      this.running = false;
    }
  }
}
