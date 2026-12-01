import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, In } from 'typeorm';
import { withTx } from '../../database/tx-context';
import { PlanEntity } from './entities/plan.entity';
import { SubscriptionEntity } from './entities/subscription.entity';
import { BillingRepository, PlanRecord, SubscriptionRecord } from './billing.repository';

// Subscriptions are RLS-scoped (fail-closed since migration 033): tenant
// methods set the app.tenant_id GUC via withTx; the cross-tenant admin paths
// go through the platform_list_subscriptions()/platform_run_dunning()
// SECURITY DEFINER functions.
@Injectable()
export class TypeOrmBillingRepository extends BillingRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private planToRecord(p: PlanEntity): PlanRecord {
    return {
      id: p.id,
      name: p.name,
      monthlyPricePaisa: p.monthlyPricePaisa,
      yearlyPricePaisa: p.yearlyPricePaisa,
      limits: p.limits ?? {},
      commissionBps: p.commissionBps,
      commissionCapPaisa: p.commissionCapPaisa ?? null,
      active: p.active
    };
  }

  private subToRecord(s: SubscriptionEntity, planName: string): SubscriptionRecord {
    return {
      id: s.id,
      tenantId: s.tenantId,
      planId: s.planId,
      planName,
      cycle: s.cycle as SubscriptionRecord['cycle'],
      status: s.status as SubscriptionRecord['status'],
      currentPeriodEnd: s.currentPeriodEnd.toISOString(),
      paymentRef: s.paymentRef ?? null,
      cancelReason: s.cancelReason ?? null,
      cancelledAt: s.cancelledAt ? s.cancelledAt.toISOString() : null,
      createdAt: s.createdAt.toISOString()
    };
  }

  private periodDays(cycle: 'monthly' | 'yearly'): number {
    return cycle === 'yearly' ? 365 : 30;
  }

  async listPlans(): Promise<PlanRecord[]> {
    const rows = await this.dataSource.getRepository(PlanEntity).find({
      where: { active: true },
      order: { monthlyPricePaisa: 'ASC' }
    });
    return rows.map((p) => this.planToRecord(p));
  }

  // FR-SUB-005: a verified upgrade replaces the active subscription
  // immediately. A pending capture (options.status === 'pending_payment')
  // supersedes older pending requests and leaves the current effective
  // subscription untouched until an admin verifies the payment.
  async subscribe(
    tenantId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    paymentRef?: string | null,
    options?: { status?: 'active' | 'pending_payment'; reason?: string }
  ): Promise<SubscriptionRecord> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: planId, active: true } });
      if (!plan) throw new Error('PLAN_NOT_FOUND');

      const now = new Date();
      const status = options?.status === 'pending_payment' ? 'pending_payment' : 'active';
      // adm-12: an admin reassignment names itself (and its reason) on the
      // retired row so the audit trail explains why it ended.
      const reassignReason = options?.reason ? 'admin-reassign: ' + options.reason : 'admin-reassign';

      if (status === 'pending_payment') {
        // A new request supersedes an older unverified one; zero its period
        // end (1s in the past — clock-skew safe) so the "cancelled but
        // within period" branch never resurrects it.
        const past = new Date(now.getTime() - 1000);
        await em.getRepository(SubscriptionEntity).update(
          { tenantId, status: 'pending_payment' },
          { status: 'cancelled', cancelReason: 'superseded', cancelledAt: past, currentPeriodEnd: past, updatedAt: now }
        );
      } else {
        // The immediate-activate path replaces the effective subscription AND
        // retires any stale pending request, so a later admin verify can
        // never resurrect an abandoned request.
        // SYS2-DB-001: zero the retired row's period end too (1s in the past —
        // clock-skew safe), mirroring the pending-supersede path below. A
        // yearly -> monthly reassignment used to leave the retired yearly row
        // with a future end, so the request-time gate's cancelled-grace branch
        // could keep a later-suspended shop selling for months.
        const past = new Date(now.getTime() - 1000);
        await em
          .getRepository(SubscriptionEntity)
          .update(
            { tenantId, status: In(['active', 'trial', 'dunning']) },
            { status: 'cancelled', cancelReason: reassignReason, currentPeriodEnd: past, updatedAt: now }
          );
        await em.getRepository(SubscriptionEntity).update(
          { tenantId, status: 'pending_payment' },
          { status: 'cancelled', cancelReason: 'superseded', cancelledAt: past, currentPeriodEnd: past, updatedAt: now }
        );
      }

      const entity = em.create(SubscriptionEntity, {
        id: randomUUID(),
        tenantId,
        planId,
        cycle,
        status,
        currentPeriodEnd: new Date(now.getTime() + this.periodDays(cycle) * 24 * 60 * 60 * 1000),
        paymentRef: paymentRef ?? null,
        cancelReason: null,
        cancelledAt: null,
        createdAt: now,
        updatedAt: now
      });
      await em.save(entity);
      return this.subToRecord(entity, plan.name);
    });
  }

  // Effective-only: a pending request grants nothing (fail-closed limits).
  async getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const rows = await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      return em
        .getRepository(SubscriptionEntity)
        .createQueryBuilder('s')
        .innerJoin(PlanEntity, 'p', 'p.id = s.planId')
        .addSelect(['p.name'])
        .where('s.tenantId = :tenantId', { tenantId })
        .andWhere("(s.status IN ('active', 'trial', 'dunning') OR (s.status = 'cancelled' AND s.currentPeriodEnd > now()))")
        .orderBy("CASE WHEN s.status IN ('active', 'trial', 'dunning') THEN 0 ELSE 1 END", 'ASC')
        .addOrderBy('s.createdAt', 'DESC')
        .limit(1)
        .getRawAndEntities();
    });
    if (rows.entities.length === 0) return undefined;
    const planName = (rows.raw[0] as { p_name?: string })?.p_name ?? 'Unknown';
    return this.subToRecord(rows.entities[0], planName);
  }

  // dash-08: latest effective-or-pending row (drives GET /subscriptions/me).
  // Mirrors getSubscription's CASE ordering: effective statuses rank above
  // cancelled-within-period rows so an abandoned cancelled row never shadows
  // a live one. A cancelled pending request never matches: cancel() zeroes
  // its current_period_end.
  async getLatestSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const rows = await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      return em
        .getRepository(SubscriptionEntity)
        .createQueryBuilder('s')
        .innerJoin(PlanEntity, 'p', 'p.id = s.planId')
        .addSelect(['p.name'])
        .where('s.tenantId = :tenantId', { tenantId })
        .andWhere(
          "(s.status IN ('active', 'trial', 'dunning', 'pending_payment') OR (s.status = 'cancelled' AND s.currentPeriodEnd > now()))"
        )
        .orderBy("CASE WHEN s.status IN ('active', 'trial', 'dunning', 'pending_payment') THEN 0 ELSE 1 END", 'ASC')
        .addOrderBy('s.createdAt', 'DESC')
        .limit(1)
        .getRawAndEntities();
    });
    if (rows.entities.length === 0) return undefined;
    const planName = (rows.raw[0] as { p_name?: string })?.p_name ?? 'Unknown';
    return this.subToRecord(rows.entities[0], planName);
  }

  // dash-08: admin verification — promote the latest pending request to
  // active (period restarts at verification) and cancel the superseded
  // effective row. Returns the re-fetched promoted row so the response body
  // carries the fresh period end.
  async verifySubscriptionPayment(tenantId: string): Promise<SubscriptionRecord> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const repo = em.getRepository(SubscriptionEntity);
      const pending = await repo.findOne({
        where: { tenantId, status: 'pending_payment' },
        order: { createdAt: 'DESC' }
      });
      if (!pending) throw new Error('NO_PENDING_SUBSCRIPTION');

      const now = new Date();
      await repo.update(
        { tenantId, status: In(['active', 'trial', 'dunning']) },
        { status: 'cancelled', cancelReason: 'superseded', cancelledAt: now, updatedAt: now }
      );
      const cycle = pending.cycle as 'monthly' | 'yearly';
      await repo.update(
        { id: pending.id },
        {
          status: 'active',
          currentPeriodEnd: new Date(now.getTime() + this.periodDays(cycle) * 24 * 60 * 60 * 1000),
          updatedAt: now
        }
      );
      // Re-fetch: the response must reflect the DB state (fresh period end).
      const promoted = await repo.findOne({ where: { id: pending.id } });
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: pending.planId } });
      return this.subToRecord(promoted!, plan?.name ?? 'Unknown');
    });
  }

  async listSubscriptions(): Promise<SubscriptionRecord[]> {
    const rows: {
      id: string;
      tenant_id: string;
      plan_id: string;
      plan_name: string;
      cycle: string;
      status: string;
      current_period_end: Date | string;
      payment_ref: string | null;
      cancel_reason: string | null;
      cancelled_at: Date | string | null;
      created_at: Date | string;
    }[] = await this.dataSource.query('SELECT * FROM platform_list_subscriptions()');
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      planId: r.plan_id,
      planName: r.plan_name,
      cycle: r.cycle as SubscriptionRecord['cycle'],
      status: r.status as SubscriptionRecord['status'],
      currentPeriodEnd: new Date(r.current_period_end).toISOString(),
      paymentRef: r.payment_ref,
      cancelReason: r.cancel_reason,
      cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString()
    }));
  }

  // dash-08: cancels the LATEST effective-or-pending row (matches what
  // /subscriptions/me shows). Cancelling a pending request also zeroes its
  // period end (1s in the past — clock-skew safe) so it can never reappear
  // via the "cancelled but within period" branch. For a shop holding an
  // active subscription plus a newer pending request this rejects the
  // pending request while the effective plan keeps running — the admin
  // "reject pending" semantics (openapi documents this).
  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const repo = em.getRepository(SubscriptionEntity);
      const target = await repo.findOne({
        where: { tenantId, status: In(['active', 'trial', 'dunning', 'pending_payment']) },
        order: { createdAt: 'DESC' }
      });
      if (!target) {
        const any = await repo.findOne({ where: { tenantId }, order: { createdAt: 'DESC' } });
        throw new Error(any ? 'ALREADY_CANCELLED' : 'NO_SUBSCRIPTION');
      }
      const now = new Date();
      const wasPending = target.status === 'pending_payment';
      await repo.update(
        { id: target.id },
        {
          status: 'cancelled',
          cancelReason: reason || null,
          cancelledAt: now,
          ...(wasPending ? { currentPeriodEnd: new Date(now.getTime() - 1000) } : {}),
          updatedAt: now
        }
      );
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: target.planId } });
      target.status = 'cancelled';
      target.cancelReason = reason || null;
      target.cancelledAt = now;
      if (wasPending) target.currentPeriodEnd = new Date(now.getTime() - 1000);
      return this.subToRecord(target, plan?.name ?? 'Unknown');
    });
  }
}
