import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { logJson } from '../../common/observability/json-log';

// PERF-014: stale open-cart expiry. Nothing today ever moves an abandoned
// 'open' pos_carts row to 'expired'. This background pass expires open/held
// carts untouched for CART_PRUNE_MAX_AGE_HOURS so the table cannot grow
// without bound. House background-loop pattern (OutboxService /
// DunningSchedulerService): plain setInterval started by Nest lifecycle
// hooks, env-gated so dev, CI and tests keep today's behavior unless opted in.
const DEFAULT_MAX_AGE_HOURS = 24;
const DEFAULT_INTERVAL_HOURS = 6;

@Injectable()
export class CartPrunerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly dataSource: DataSource) {}

  onApplicationBootstrap(): void {
    if (process.env.CART_PRUNE_ENABLED !== 'true') return;
    void this.runOnce();
    const intervalMs = this.parseHours(process.env.CART_PRUNE_INTERVAL_HOURS, DEFAULT_INTERVAL_HOURS) * 3_600_000;
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Expires carts untouched for maxAgeHours; returns the row count. */
  async runOnce(): Promise<number> {
    if (this.running || !this.dataSource.isInitialized) return 0;
    this.running = true;
    try {
      const maxAgeHours = this.parseHours(process.env.CART_PRUNE_MAX_AGE_HOURS, DEFAULT_MAX_AGE_HOURS);
      // SECURITY DEFINER wrapper from 063: pos_carts is RLS-forced and
      // fail-closed for the app role, so cross-tenant expiry must go through
      // the owner function (pattern: 015, 050).
      const rows = await this.dataSource.query('SELECT pos_expire_stale_carts($1) AS expired', [maxAgeHours]);
      const expired = Number(rows?.[0]?.expired ?? 0);
      if (expired > 0) logJson('info', '[cart-pruner] expired stale open carts', { expired });
      return expired;
    } catch (err) {
      logJson('warn', '[cart-pruner] pass failed', { error: err instanceof Error ? err.message : String(err) });
      return 0;
    } finally {
      this.running = false;
    }
  }

  private parseHours(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      logJson('warn', '[cart-pruner] invalid hours value', { raw, fallbackHours: fallback });
      return fallback;
    }
    return n;
  }
}
