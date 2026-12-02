import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { logJson } from '../../common/observability/json-log';
import { AdminService } from './admin.service';
import { captureBackgroundError } from '../../common/observability/sentry';

// adm-08: scheduled dunning pass. The on-demand endpoint (POST
// /admin/billing/run-dunning) existed since migration 033 but nothing ever
// invoked it on a schedule, so overdue subscriptions never moved to
// dunning/suspended in a live deployment. This worker mirrors the house
// background-loop pattern (OutboxService / AuditService flusher): a plain
// setInterval started by the Nest lifecycle hooks, gated by an env flag so
// dev, CI and tests keep today's behavior unless explicitly opted in.
const DEFAULT_INTERVAL_HOURS = 24;
const MAX_INTERVAL_HOURS = 168; // 1 week; Node's 2^31-1 ms cap is ~24.8 days

function parseIntervalHours(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_INTERVAL_HOURS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL_HOURS) {
    logJson('warn', '[dunning] invalid DUNNING_SCHEDULER_INTERVAL_HOURS', {
      raw,
      fallbackHours: DEFAULT_INTERVAL_HOURS
    });
    return DEFAULT_INTERVAL_HOURS;
  }
  return n;
}

@Injectable()
export class DunningSchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.DUNNING_SCHEDULER_ENABLED !== 'true') return;
    // Converge immediately on boot (restarts catch up missed passes), then
    // run on the configured interval.
    void this.runOnce();
    const intervalMs = parseIntervalHours(process.env.DUNNING_SCHEDULER_INTERVAL_HOURS) * 3_600_000;
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One dunning pass. Public so tests (and a future admin trigger) can call
   * it directly. Never throws: the interval callback must survive transient
   * DB outages and retry on the next tick; failures are logged as the
   * alerting signal.
   */
  async runOnce(): Promise<{ dunning: number; suspended: number } | null> {
    if (this.running) return null; // single-flight: a slow pass must not pile up
    this.running = true;
    try {
      const result = await this.admin.runDunning();
      this.audit.record({
        actor: 'system',
        tenantId: null,
        action: 'admin.billing.dunning_run',
        resource: 'billing/dunning',
        after: { ...result, scheduled: true }
      });
      if (result.dunning > 0 || result.suspended > 0) {
        logJson('info', '[dunning] scheduled pass', {
          dunning: result.dunning,
          suspended: result.suspended
        });
      }
      return result;
    } catch (err) {
      captureBackgroundError(err, { scheduler: 'dunning' });
      return null;
    } finally {
      this.running = false;
    }
  }
}
