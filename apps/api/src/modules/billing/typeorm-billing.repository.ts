import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { PlanEntity } from './entities/plan.entity';
import { SubscriptionEntity } from './entities/subscription.entity';
import { BillingRepository, PlanRecord, SubscriptionRecord } from './billing.repository';

// Plans and subscriptions are platform-level tables (no RLS); tenant scoping
// is explicit in the WHERE clauses.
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
  async subscribe(tenantId: string, planId: string, cycle: 'monthly' | 'yearly'): Promise<SubscriptionRecord> {
    return this.dataSource.transaction(async (em) => {
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: planId, active: true } });
      if (!plan) throw new Error('PLAN_NOT_FOUND');

      await em
        .getRepository(SubscriptionEntity)
        .update(
          { tenantId, status: 'active' },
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
        paymentRef: null,
        createdAt: now,
        updatedAt: now
      });
      await em.save(entity);
      return this.subToRecord(entity, plan.name);
    });
  }

  async getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const rows = await this.dataSource
      .getRepository(SubscriptionEntity)
      .createQueryBuilder('s')
      .innerJoin(PlanEntity, 'p', 'p.id = s.planId')
      .addSelect(['p.name'])
      .where('s.tenantId = :tenantId', { tenantId })
      .orderBy('s.createdAt', 'DESC')
      .limit(1)
      .getRawAndEntities();
    if (rows.entities.length === 0) return undefined;
    const planName = (rows.raw[0] as { p_name?: string })?.p_name ?? 'Unknown';
    return this.subToRecord(rows.entities[0], planName);
  }

  async listSubscriptions(): Promise<SubscriptionRecord[]> {
    const rows = await this.dataSource
      .getRepository(SubscriptionEntity)
      .createQueryBuilder('s')
      .innerJoin(PlanEntity, 'p', 'p.id = s.planId')
      .addSelect(['p.name'])
      .orderBy('s.createdAt', 'DESC')
      .getRawAndEntities();
    return rows.entities.map((s, i) => {
      const planName = (rows.raw[i] as { p_name?: string })?.p_name ?? 'Unknown';
      return this.subToRecord(s, planName);
    });
  }

  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    return this.dataSource.transaction(async (em) => {
      const repo = em.getRepository(SubscriptionEntity);
      const active = await repo.findOne({
        where: { tenantId, status: 'active' },
        order: { createdAt: 'DESC' }
      });
      if (!active) {
        const any = await repo.findOne({ where: { tenantId }, order: { createdAt: 'DESC' } });
        throw new Error(any ? 'ALREADY_CANCELLED' : 'NO_SUBSCRIPTION');
      }
      await repo.update({ id: active.id }, { status: 'cancelled', updatedAt: new Date() });
      void reason;
      const plan = await em.getRepository(PlanEntity).findOne({ where: { id: active.planId } });
      active.status = 'cancelled';
      return this.subToRecord(active, plan?.name ?? 'Unknown');
    });
  }
}
