import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { BillingRepository, PLAN_IDS, PlanRecord, SubscriptionRecord } from './billing.repository';

const PLANS: PlanRecord[] = [
  { id: PLAN_IDS.trial, name: 'Free Trial', monthlyPricePaisa: 0, yearlyPricePaisa: 0, limits: { products: 50, staff: 1 }, commissionBps: 300, commissionCapPaisa: 100000, active: true },
  { id: PLAN_IDS.starter, name: 'Starter', monthlyPricePaisa: 300000, yearlyPricePaisa: 2900000, limits: { products: 500, staff: 3 }, commissionBps: 250, commissionCapPaisa: 250000, active: true },
  { id: PLAN_IDS.growth, name: 'Growth', monthlyPricePaisa: 800000, yearlyPricePaisa: 7700000, limits: { products: 2000, staff: 10 }, commissionBps: 150, commissionCapPaisa: 500000, active: true },
  { id: PLAN_IDS.pro, name: 'Pro', monthlyPricePaisa: 2000000, yearlyPricePaisa: 19200000, limits: { products: 10000, staff: 50 }, commissionBps: 0, commissionCapPaisa: null, active: true }
];

const EFFECTIVE = ['active', 'trial', 'dunning'] as const;
const LATEST_VIEW = ['active', 'trial', 'dunning', 'pending_payment'] as const;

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
    paymentRef?: string | null,
    options?: { status?: 'active' | 'pending_payment'; reason?: string }
  ): Promise<SubscriptionRecord> {
    const plan = PLANS.find((p) => p.id === planId && p.active);
    if (!plan) throw new HttpException('PLAN_NOT_FOUND', 404);
    const nowIso = new Date().toISOString();
    const status = options?.status === 'pending_payment' ? 'pending_payment' : 'active';
    // adm-12: an admin reassignment names itself (and its reason) on the
    // retired row so the audit trail explains why it ended.
    const reassignReason = options?.reason ? 'admin-reassign: ' + options.reason : 'admin-reassign';
    // dash-08: clock-skew-safe zeroing (1s in the past) so a cancelled
    // pending row never matches the cancelled-within-period branch.
    const pastIso = new Date(Date.now() - 1000).toISOString();
    for (const existing of this.subscriptions) {
      if (existing.tenantId !== tenantId) continue;
      if (status === 'pending_payment') {
        // Supersede older pending requests; leave the effective sub intact.
        if (existing.status === 'pending_payment') {
          existing.status = 'cancelled';
          existing.cancelReason = 'superseded';
          existing.cancelledAt = pastIso;
          existing.currentPeriodEnd = pastIso;
        }
      } else {
        // Immediate activate: retire both the effective sub and any stale
        // pending request so a later verify can never resurrect it.
        if (EFFECTIVE.includes(existing.status as (typeof EFFECTIVE)[number]) || existing.status === 'pending_payment') {
          const wasPending = existing.status === 'pending_payment';
          existing.status = 'cancelled';
          existing.cancelReason = wasPending ? 'superseded' : reassignReason;
          existing.cancelledAt = pastIso;
          // SYS2-DB-001: retire the period end for EVERY retired row (parity
          // with the TypeORM path). A yearly -> monthly reassignment used to
          // keep a future end on the retired row, which the request-time gate
          // treated as paid-through grace even after the new row was suspended.
          existing.currentPeriodEnd = pastIso;
        }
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
      status,
      currentPeriodEnd: new Date(Date.now() + periodMs).toISOString(),
      paymentRef: paymentRef ?? null,
      cancelReason: null,
      cancelledAt: null,
      createdAt: nowIso
    };
    this.subscriptions.push(sub);
    return sub;
  }

  // Effective-only (fail-closed limits): a pending request grants nothing.
  async getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    const active = [...tenantSubs].reverse().find((s) => EFFECTIVE.includes(s.status as (typeof EFFECTIVE)[number]));
    if (active) return active;
    const now = Date.now();
    return [...tenantSubs]
      .reverse()
      .find((s) => s.status === 'cancelled' && new Date(s.currentPeriodEnd).getTime() > now);
  }

  // dash-08: latest effective-or-pending row (drives /subscriptions/me).
  async getLatestSubscription(tenantId: string): Promise<SubscriptionRecord | undefined> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    const now = Date.now();
    return [...tenantSubs].reverse().find(
      (s) =>
        LATEST_VIEW.includes(s.status as (typeof LATEST_VIEW)[number]) ||
        (s.status === 'cancelled' && new Date(s.currentPeriodEnd).getTime() > now)
    );
  }

  // dash-08: admin verification promotes the pending request to active.
  async verifySubscriptionPayment(tenantId: string): Promise<SubscriptionRecord> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    const pending = [...tenantSubs].reverse().find((s) => s.status === 'pending_payment');
    if (!pending) throw new HttpException('NO_PENDING_SUBSCRIPTION', 404);
    const nowIso = new Date().toISOString();
    for (const existing of tenantSubs) {
      if (EFFECTIVE.includes(existing.status as (typeof EFFECTIVE)[number])) {
        existing.status = 'cancelled';
        existing.cancelReason = 'superseded';
        existing.cancelledAt = nowIso;
      }
    }
    pending.status = 'active';
    const periodDays = pending.cycle === 'yearly' ? 365 : 30;
    pending.currentPeriodEnd = new Date(Date.now() + periodDays * 24 * 60 * 60 * 1000).toISOString();
    return pending;
  }

  async listSubscriptions(): Promise<SubscriptionRecord[]> {
    return this.subscriptions.filter((s) => LATEST_VIEW.includes(s.status as (typeof LATEST_VIEW)[number]));
  }

  // dash-08: cancels the latest effective-or-pending row; a cancelled
  // pending row gets a past period end so it never resurrects.
  async cancel(tenantId: string, reason: string): Promise<SubscriptionRecord> {
    const tenantSubs = this.subscriptions.filter((s) => s.tenantId === tenantId);
    if (tenantSubs.length === 0) throw new HttpException('NO_SUBSCRIPTION', 404);
    const target = [...tenantSubs].reverse().find((s) =>
      LATEST_VIEW.includes(s.status as (typeof LATEST_VIEW)[number])
    );
    if (!target) throw new HttpException('ALREADY_CANCELLED', 409);
    const wasPending = target.status === 'pending_payment';
    target.status = 'cancelled'; // active until period end per FR-SUB-008
    target.cancelReason = reason || null;
    target.cancelledAt = new Date().toISOString();
    if (wasPending) target.currentPeriodEnd = new Date(Date.now() - 1000).toISOString();
    return target;
  }
}
