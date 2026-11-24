// Repository seam for billing: TypeORM implementation backed by the plans and
// subscriptions tables (migration 001); in-memory fallback without a database.
export interface PlanRecord {
  id: string;
  name: string;
  monthlyPricePaisa: number;
  yearlyPricePaisa: number;
  limits: Record<string, number>;
  commissionBps: number;
  commissionCapPaisa?: number | null;
  active: boolean;
}

export interface SubscriptionRecord {
  id: string;
  tenantId: string;
  planId: string;
  planName: string;
  cycle: 'monthly' | 'yearly';
  status: 'trial' | 'active' | 'dunning' | 'suspended' | 'cancelled';
  currentPeriodEnd: string;
  paymentRef?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
}

// Fixed plan IDs shared by both implementations (seeded by migration 006).
export const PLAN_IDS = {
  trial: '10000000-0000-4000-8000-000000000001',
  starter: '10000000-0000-4000-8000-000000000002',
  growth: '10000000-0000-4000-8000-000000000003',
  pro: '10000000-0000-4000-8000-000000000004'
} as const;

export abstract class BillingRepository {
  abstract listPlans(): Promise<PlanRecord[]>;
  abstract subscribe(
    tenantId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    paymentRef?: string | null
  ): Promise<SubscriptionRecord>;
  abstract getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined>;
  abstract listSubscriptions(): Promise<SubscriptionRecord[]>;
  abstract cancel(tenantId: string, reason: string): Promise<SubscriptionRecord>;
}
