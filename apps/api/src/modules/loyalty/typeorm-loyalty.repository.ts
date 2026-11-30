import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withRead, withTx } from '../../database/tx-context';
import {
  DEFAULT_LOYALTY_CONFIG,
  LoyaltyConfig,
  LoyaltyEntry,
  LoyaltyRepository,
  parseLoyaltyConfig
} from './loyalty.repository';

@Injectable()
export class TypeOrmLoyaltyRepository extends LoyaltyRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private async scope(em: import('typeorm').EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  // loy-02: per-tenant config from tenants.loyalty_config ('{}' -> defaults).
  // Defense-in-depth: malformed stored jsonb (direct SQL write, a future app
  // version) must never 500 hot read paths (checkout, earn/redeem) — fall
  // back to defaults and log.
  private async configOf(em: import('typeorm').EntityManager, tenantId: string): Promise<LoyaltyConfig> {
    const rows: { loyalty_config: unknown }[] = await em.query(
      'SELECT loyalty_config FROM tenants WHERE id = $1 LIMIT 1',
      [tenantId]
    );
    try {
      return parseLoyaltyConfig(rows[0]?.loyalty_config);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          type: 'LOYALTY_CONFIG_INVALID',
          tenantId,
          error: err instanceof Error ? err.message : String(err),
          timestamp: new Date().toISOString()
        })
      );
      return { ...DEFAULT_LOYALTY_CONFIG };
    }
  }

  async getConfig(tenantId: string): Promise<LoyaltyConfig> {
    // PERF-004: read-only config fetch uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, (em) => this.configOf(em, tenantId));
  }

  // loy-02: materialize expired earn points as negative 'expiry' ledger rows
  // and zero their `remaining`, so SUM(delta) keeps matching the live
  // balance. Callers hold the per-customer advisory lock.
  private async sweepExpired(em: import('typeorm').EntityManager, tenantId: string, phone: string): Promise<void> {
    await em.query(
      `WITH expired AS (
         SELECT e.id, e.created_at, e.remaining,
                (SELECT COALESCE(SUM(delta), 0) FROM loyalty_ledger l
                  WHERE l.tenant_id = e.tenant_id AND l.customer_phone = e.customer_phone)::int AS base
           FROM loyalty_ledger e
          WHERE e.tenant_id = $1 AND e.customer_phone = $2
            AND e.remaining > 0 AND e.expires_at IS NOT NULL AND e.expires_at <= now()
       )
       INSERT INTO loyalty_ledger (id, tenant_id, customer_phone, delta, reason, ref_id, balance_after, remaining, expires_at)
       SELECT gen_random_uuid(), $1, $2, -remaining, 'expiry', id,
              base - SUM(remaining) OVER (ORDER BY created_at, id), 0, NULL
         FROM expired`,
      [tenantId, phone]
    );
    await em.query(
      `UPDATE loyalty_ledger SET remaining = 0
        WHERE tenant_id = $1 AND customer_phone = $2
          AND remaining > 0 AND expires_at IS NOT NULL AND expires_at <= now()`,
      [tenantId, phone]
    );
  }

  async balance(tenantId: string, rawPhone: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    // PERF-004: read-only balance query uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      // loy-02: live balance = SUM(delta) minus the unexpired remainder of
      // earn rows whose time is up (sweep materialization happens on writes).
      const rows: { balance: string | null }[] = await em.query(
        `SELECT (COALESCE(SUM(delta), 0)
                 - COALESCE(SUM(remaining) FILTER (WHERE remaining > 0 AND expires_at <= now()), 0))::text AS balance
           FROM loyalty_ledger
          WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)`,
        [tenantId, phone, rawPhone]
      );
      return Number(rows[0].balance);
    });
  }

  private async post(
    em: import('typeorm').EntityManager,
    tenantId: string,
    rawPhone: string,
    delta: number,
    reason: string,
    refId: string | undefined,
    minBalance = Number.MIN_SAFE_INTEGER,
    entry?: { remaining?: number | null; expiresAt?: Date | null }
  ): Promise<number> {
    const phone = normalizePhone(rawPhone);
    // M-05: serialize concurrent earn/redeem per customer so the read-then-
    // write balance cannot double-spend points under concurrency.
    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId + ':' + phone]);
    // loy-02: drop points past their expiry before guarding, so the guard
    // sees the live balance and expired earns cannot be redeemed.
    await this.sweepExpired(em, tenantId, phone);
    const rows: { balance: string | null }[] = await em.query(
      'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
      [tenantId, phone, rawPhone]
    );
    const current = Number(rows[0].balance);
    const balanceAfter = current + delta;
    // The guard runs INSIDE the lock so concurrent redemptions cannot both pass.
    if (balanceAfter < minBalance) throw new Error('INSUFFICIENT_POINTS');
    if (delta < 0) {
      // loy-02: consume expiring earn batches FIFO (soonest-expiring first)
      // so a later expiry sweep can never double-deduct spent points.
      await em.query(
        `WITH consumed AS (
           SELECT id,
                  LEAST(remaining,
                        GREATEST($3::int - COALESCE(SUM(remaining) OVER (
                          ORDER BY expires_at ASC NULLS LAST, created_at, id
                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS used
             FROM loyalty_ledger
            WHERE tenant_id = $1 AND customer_phone = $2 AND remaining > 0
         )
         UPDATE loyalty_ledger AS e
            SET remaining = e.remaining - c.used
           FROM consumed c
          WHERE e.id = c.id AND c.used > 0`,
        [tenantId, phone, -delta]
      );
    }
    await em.query(
      'INSERT INTO loyalty_ledger (id, tenant_id, customer_phone, delta, reason, ref_id, balance_after, remaining, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [randomUUID(), tenantId, phone, delta, reason, refId ?? null, balanceAfter, entry?.remaining ?? null, entry?.expiresAt ?? null]
    );
    return balanceAfter;
  }

  async earn(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const cfg = await this.configOf(em, tenantId);
      // loy-02: earn is a no-op while the program is disabled.
      if (!cfg.enabled) return this.balance(tenantId, phone);
      return this.post(em, tenantId, phone, points, reason, refId, Number.MIN_SAFE_INTEGER, {
        remaining: points,
        expiresAt: cfg.expiryDays != null && cfg.expiryDays > 0
          ? new Date(Date.now() + cfg.expiryDays * 86_400_000)
          : null
      });
    });
  }

  async redeem(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const cfg = await this.configOf(em, tenantId);
      // loy-02: redemption is rejected while the program is disabled. This is
      // a repository-level backstop: the client-facing 400 lives at the POS
      // checkout edge, which pre-gates on the same config.
      if (!cfg.enabled) throw new Error('LOYALTY_DISABLED');
      // Balance guard lives inside post()'s advisory lock (H-3): the
      // pre-check here would be raceable.
      return this.post(em, tenantId, phone, -points, reason, refId, 0);
    });
  }

  // loy-01: credit redeemed points back on order reversal. Idempotent per
  // (reason, ref_id): a repeated reversal call is a no-op.
  // loy-02: reversal credits carry remaining NULL / expires_at NULL, so they
  // never expire and are consumed FIFO-last.
  async redeemReversal(tenantId: string, rawPhone: string, points: number, refId: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    if (!Number.isFinite(points) || points <= 0) return 0;
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId + ':' + phone]);
      const existing: { n: string }[] = await em.query(
        "SELECT count(*)::text AS n FROM loyalty_ledger WHERE tenant_id = $1 AND reason = 'redeem_reversal' AND ref_id = $2",
        [tenantId, refId]
      );
      if (Number(existing[0]?.n ?? 0) > 0) {
        const rows: { balance: string | null }[] = await em.query(
          'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
          [tenantId, phone, rawPhone]
        );
        return Number(rows[0]?.balance ?? 0);
      }
      return this.post(em, tenantId, phone, Math.floor(points), 'redeem_reversal', refId, Number.MIN_SAFE_INTEGER);
    });
  }

  // P4-H03: Claw back earned loyalty points on order cancellation, invoice void, or refund (floored at 0 balance).
  // loy-02: post() sweeps expired batches and consumes remaining FIFO before
  // inserting -deduct. The advisory lock is xact-scoped and reentrant.
  async clawback(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId + ':' + phone]);
      await this.sweepExpired(em, tenantId, phone);
      const rows: { balance: string | null }[] = await em.query(
        'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
        [tenantId, phone, rawPhone]
      );
      const current = Number(rows[0].balance);
      const deduct = Math.min(Math.max(0, current), Math.max(0, points));
      if (deduct <= 0) return current;
      return this.post(em, tenantId, rawPhone, -deduct, reason, refId);
    });
  }

  async history(tenantId: string, rawPhone: string): Promise<LoyaltyEntry[]> {
    const phone = normalizePhone(rawPhone);
    // PERF-004: read-only ledger history uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: {
        id: string; tenant_id: string; customer_phone: string; delta: number;
        reason: string; ref_id: string | null; balance_after: number; created_at: Date;
        remaining: number | null; expires_at: Date | null;
      }[] = await em.query(
        'SELECT id, tenant_id, customer_phone, delta, reason, ref_id, balance_after, created_at, remaining, expires_at FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2) ORDER BY created_at DESC LIMIT 50',
        [tenantId, phone, rawPhone]
      );
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        phone: r.customer_phone,
        delta: Number(r.delta),
        reason: r.reason,
        refId: r.ref_id ?? undefined,
        balanceAfter: Number(r.balance_after),
        at: new Date(r.created_at).toISOString(),
        remaining: r.remaining == null ? undefined : Number(r.remaining),
        expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : undefined
      }));
    });
  }
}
