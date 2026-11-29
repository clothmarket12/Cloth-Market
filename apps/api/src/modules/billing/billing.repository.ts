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

// dash-08: 'pending_payment' = self-serve paid request captured with a
// payment reference; grants NO entitlements until an admin verifies.
export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'dunning'
  | 'suspended'
  | 'cancelled'
  | 'pending_payment';

export interface SubscriptionRecord {
  id: string;
  tenantId: string;
  planId: string;
  planName: string;
  cycle: 'monthly' | 'yearly';
  status: SubscriptionStatus;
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
  // options.status === 'pending_payment' captures a paid upgrade request
  // WITHOUT replacing the current effective subscription; 'active' (default)
  // keeps the immediate-replace semantics (admin-assigned, free plans).
  abstract subscribe(
    tenantId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    paymentRef?: string | null,
    // adm-12: reason records WHY an effective row was retired by an
    // admin-assigned plan change (stored on the retired row's cancelReason).
    options?: { status?: 'active' | 'pending_payment'; reason?: string }
  ): Promise<SubscriptionRecord>;
  // Effective subscription only (verified/free): drives plan-limit enforcement
  // (staff/products). A pending request never grants entitlements.
  abstract getSubscription(tenantId: string): Promise<SubscriptionRecord | undefined>;
  // Latest effective-or-pending row: drives GET /subscriptions/me so the
  // dashboard can show an in-flight upgrade request.
  abstract getLatestSubscription(tenantId: string): Promise<SubscriptionRecord | undefined>;
  abstract listSubscriptions(): Promise<SubscriptionRecord[]>;
  // Cancels the latest effective-or-pending row (matches what /me shows).
  abstract cancel(tenantId: string, reason: string): Promise<SubscriptionRecord>;
  // Admin verification: promote the pending request to active (fresh period
  // end) and cancel the superseded effective subscription.
  abstract verifySubscriptionPayment(tenantId: string): Promise<SubscriptionRecord>;
}
