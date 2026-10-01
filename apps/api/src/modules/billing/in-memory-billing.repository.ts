import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BillingRepository, PLAN_IDS, PlanRecord, SubscriptionRecord } from './billing.repository';

const PLANS: PlanRecord[] = [
  { id: PLAN_IDS.trial, name: 'Free Trial', monthlyPricePaisa: 0, yearlyPricePaisa: 0, limits: { products: 50, staff: 1 }, commissionBps: 300, active: true },
  { id: PLAN_IDS.starter, name: 'Starter', monthlyPricePaisa: 300000, yearlyPricePaisa: 2900000, limits: { products: 500, staff: 3 }, commissionBps: 250, active: true },
  { id: PLAN_IDS.growth, name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, commissionBps: 150, active: true },
  { id: PLAN_IDS.pro, name: 'Pro', monthlyPricePaisa: 2000000, yearlyPricePaisa: 19200000, limits: { products: 10000, staff: 50 }, commissionBps: 0, active: true }
];

@Injectable()
export class InMemoryBillingRepository extends BillingRepository {
  private readonly subscriptions = new Map<string, SubscriptionRecord>();

  async listPlans(): Promise<PlanRecord[]> {
    return PLANS.filter((p) => p.active);
  }

  async subscribe(tenantId: string, planId: string, cycle: 'monthly' | 'yearly'): Promise<SubscriptionRecord> {
    const plan = PLANS.find((p) => p.id === planId && p.active);
    if (!plan) throw new HttpException('PLAN_NOT_FOUND', 404);
    const periodDays = cycle === 'yearly' ? 365 : 30;
    const periodMs = periodDays * 24 * 60 * 60 * 1000;
    const sub: SubscriptionRecord = {
      id: randomUUID(),
      tenantId,
      planId,
      planName: plan.name,
      cycle,
      status: 'active',
      currentPeriodEnd: new Date(Date.now() + periodMs).toISOString(),
      createdAt: new Date().toISOString()
    };
    this.subscriptions.set(tenantId, sub);
    return sub;
  }

  async getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    return this.subscriptions.get(tenantId);
  }

  async listSubscriptions(): Promise<SubscriptionRecord[]> {
    return [...this.subscriptions.values()];
  }

  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    const sub = this.subscriptions.get(tenantId);
    if (!sub) throw new HttpException('NO_SUBSCRIPTION', 404);
    if (sub.status === 'cancelled') throw new HttpException('ALREADY_CANCELLED', 409);
    sub.status = 'cancelled'; // active until period end per FR-SUB-008
    void reason;
    return sub;
  }
}
