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

  async listPlans(): Promise<PlanRecord[]> {
    const rows = await this.dataSource.getRepository(PlanEntity).find({
      where: { active: true },
      order: { monthlyPricePaisa: 'ASC' }
    });
    return rows.map((p) => this.planToRecord(p));
  }

  // FR-SUB-005: an upgrade replaces the active subscription immediately.
  async subscribe(
    tenantId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    paymentRef?: string | null
  ): Promise<SubscriptionRecord> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: planId, active: true } });
      if (!plan) throw new Error('PLAN_NOT_FOUND');

      await em
        .getRepository(SubscriptionEntity)
        .update(
          { tenantId, status: In(['active', 'trial', 'dunning']) },
          { status: 'cancelled', updatedAt: new Date() }
        );

      const periodDays = cycle === 'yearly' ? 365 : 30;
      const now = new Date();
      const entity = em.create(SubscriptionEntity, {
        id: randomUUID(),
        tenantId,
        planId,
        cycle,
        status: 'active',
        currentPeriodEnd: new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000),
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

  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const repo = em.getRepository(SubscriptionEntity);
      const active = await repo.findOne({
        where: { tenantId, status: In(['active', 'trial', 'dunning']) },
        order: { createdAt: 'DESC' }
      });
      if (!active) {
        const any = await repo.findOne({ where: { tenantId }, order: { createdAt: 'DESC' } });
        throw new Error(any ? 'ALREADY_CANCELLED' : 'NO_SUBSCRIPTION');
      }
      const now = new Date();
      await repo.update(
        { id: active.id },
        { status: 'cancelled', cancelReason: reason || null, cancelledAt: now, updatedAt: now }
      );
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: active.planId } });
      active.status = 'cancelled';
      active.cancelReason = reason || null;
      active.cancelledAt = now;
      return this.subToRecord(active, plan?.name ?? 'Unknown');
    });
  }
}
