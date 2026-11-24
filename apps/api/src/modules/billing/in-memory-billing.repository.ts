import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BillingRepository, PLAN_IDS, PlanRecord, SubscriptionRecord } from './billing.repository';

const PLANS: PlanRecord[] = [
  { id: PLAN_IDS.trial, name: 'Free Trial', monthlyPricePaisa: 0, yearlyPricePaisa: 0, limits: { products: 50, staff: 1 }, commissionBps: 300, commissionCapPaisa: 100000, active: true },
  { id: PLAN_IDS.starter, name: 'Starter', monthlyPricePaisa: 300000, yearlyPricePaisa: 2900000, limits: { products: 500, staff: 3 }, commissionBps: 250, commissionCapPaisa: 250000, active: true },
  { id: PLAN_IDS.growth, name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, commissionBps: 150, commissionCapPaisa: 500000, active: true },
  { id: PLAN_IDS.pro, name: 'Pro', monthlyPricePaisa: 2000000, yearlyPricePaisa: 19200000, limits: { products: 10000, staff: 50 }, commissionBps: 0, commissionCapPaisa: null, active: true }
];

@Injectable()
export class InMemoryBillingRepository extends BillingRepository {
  // F-081: Store full subscription history per tenant and enforce single active subscription.
  private readonly subscriptions: SubscriptionRecord[] = [];

  async listPlans(): Promise<PlanRecord[]> {
    return PLANS.filter((p) => p.active);
  }

  async subscribe(
    tenantId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    paymentRef?: string | null
  ): Promise<SubscriptionRecord> {
    const plan = PLANS.find((p) => p.id === planId && p.active);
    if (!plan) throw new HttpException('PLAN_NOT_FOUND', 404);
    const nowIso = new Date().toISOString();
    for (const existing of this.subscriptions) {
      if (existing.tenantId === tenantId && ['active', 'trial', 'dunning'].includes(existing.status)) {
        existing.status = 'cancelled';
        existing.cancelledAt = nowIso;
      }
    }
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
      paymentRef: paymentRef ?? null,
      cancelReason: null,
      cancelledAt: null,
      createdAt: nowIso
    };
    this.subscriptions.push(sub);
    return sub;
  }

  async getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    const active = [...tenantSubs].reverse().find((s) => ['active', 'trial', 'dunning'].includes(s.status));
    if (active) return active;
    const now = Date.now();
    return [...tenantSubs]
      .reverse()
      .find((s) => s.status === 'cancelled' && new Date(s.currentPeriodEnd).getTime() > now);
  }

  async listSubscriptions(): Promise<SubscriptionRecord[]> {
    return this.subscriptions.filter((s) => ['active', 'trial', 'dunning'].includes(s.status));
  }

  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    if (tenantSubs.length === 0) throw new HttpException('NO_SUBSCRIPTION', 404);
    const active = [...tenantSubs].reverse().find((s) => ['active', 'trial', 'dunning'].includes(s.status));
    if (!active) throw new HttpException('ALREADY_CANCELLED', 409);
    active.status = 'cancelled'; // active until period end per FR-SUB-008
    active.cancelReason = reason || null;
    active.cancelledAt = new Date().toISOString();
    return active;
  }
}
