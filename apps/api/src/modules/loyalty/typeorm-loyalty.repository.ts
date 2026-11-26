import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withTx } from '../../database/tx-context';
import { LoyaltyEntry, LoyaltyRepository } from './loyalty.repository';

@Injectable()
export class TypeOrmLoyaltyRepository extends LoyaltyRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private async scope(em: import('typeorm').EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  async balance(tenantId: string, rawPhone: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { balance: string | null }[] = await em.query(
        'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
        [tenantId, phone, rawPhone]
      );
      return Number(rows[0].balance);
    });
  }

  private async post(em: import('typeorm').EntityManager, tenantId: string, rawPhone: string, delta: number, reason: string, refId: string | undefined, minBalance = Number.MIN_SAFE_INTEGER): Promise<number> {
    const phone = normalizePhone(rawPhone);
    // M-05: serialize concurrent earn/redeem per customer so the read-then-
    // write balance cannot double-spend points under concurrency.
    await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId + ':' + phone]);
    const rows: { balance: string | null }[] = await em.query(
      'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
      [tenantId, phone, rawPhone]
    );
    const current = Number(rows[0].balance);
    const balanceAfter = current + delta;
    // The guard runs INSIDE the lock so concurrent redemptions cannot both pass.
    if (balanceAfter < minBalance) throw new Error('INSUFFICIENT_POINTS');
    await em.query(
      'INSERT INTO loyalty_ledger (id, tenant_id, customer_phone, delta, reason, ref_id, balance_after) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [randomUUID(), tenantId, phone, delta, reason, refId ?? null, balanceAfter]
    );
    return balanceAfter;
  }

  async earn(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      return this.post(em, tenantId, phone, points, reason, refId);
    });
  }

  async redeem(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // Balance guard lives inside post()'s advisory lock (H-3): the
      // pre-check here would be raceable.
      return this.post(em, tenantId, phone, -points, reason, refId, 0);
    });
  }

  // loy-01: credit redeemed points back on order reversal. Idempotent per
  // (reason, ref_id): a repeated reversal call is a no-op.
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
  async clawback(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tenantId + ':' + phone]);
      const rows: { balance: string | null }[] = await em.query(
        'SELECT COALESCE(SUM(delta), 0)::text AS balance FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2)',
        [tenantId, phone, rawPhone]
      );
      const current = Number(rows[0].balance);
      const deduct = Math.min(Math.max(0, current), Math.max(0, points));
      if (deduct <= 0) return current;
      const balanceAfter = current - deduct;
      await em.query(
        'INSERT INTO loyalty_ledger (id, tenant_id, customer_phone, delta, reason, ref_id, balance_after) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [randomUUID(), tenantId, phone, -deduct, reason, refId ?? null, balanceAfter]
      );
      return balanceAfter;
    });
  }

  async history(tenantId: string, rawPhone: string): Promise<LoyaltyEntry[]> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: {
        id: string; tenant_id: string; customer_phone: string; delta: number;
        reason: string; ref_id: string | null; balance_after: number; created_at: Date;
      }[] = await em.query(
        'SELECT id, tenant_id, customer_phone, delta, reason, ref_id, balance_after, created_at FROM loyalty_ledger WHERE tenant_id = $1 AND (customer_phone = $2 OR customer_phone = $3 OR normalize_pk_phone(customer_phone) = $2) ORDER BY created_at DESC LIMIT 50',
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
        at: new Date(r.created_at).toISOString()
      }));
    });
  }
}
