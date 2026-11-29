// qa-08 (6.10): per-module unit specs for the billing module — subscription
// lifecycle against the in-memory BillingRepository (F-081 single active
// subscription, dash-08 pending-capture/verify semantics). Imported by
// scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import { InMemoryBillingRepository } from '../src/modules/billing/in-memory-billing.repository';
import { PLAN_IDS } from '../src/modules/billing/billing.repository';
import { UnitCheck } from './lib/check';

const TENANT = 'ffff1111-2222-4333-8444-555566667777';

export async function runBillingSpecs(check: UnitCheck): Promise<void> {
  await check('billing: listPlans returns the active catalogue only', async () => {
    const repo = new InMemoryBillingRepository();
    const plans = await repo.listPlans();
    assert.equal(plans.length, 4);
    assert.ok(plans.every((p) => p.active));
    assert.ok(plans.some((p) => p.id === PLAN_IDS.trial));
  });

  await check('billing: subscribe to an unknown plan fails with 404', async () => {
    const repo = new InMemoryBillingRepository();
    await assert.rejects(() => repo.subscribe(TENANT, '00000000-0000-4000-8000-000000000099', 'monthly'), (e: HttpException) => e.getStatus() === 404);
  });

  await check('billing: subscribing replaces the effective subscription (single-active invariant, F-081)', async () => {
    const repo = new InMemoryBillingRepository();
    await repo.subscribe(TENANT, PLAN_IDS.starter, 'monthly');
    const second = await repo.subscribe(TENANT, PLAN_IDS.growth, 'yearly', null, { reason: 'shop grew' });
    assert.equal(second.planId, PLAN_IDS.growth);
    assert.equal(second.status, 'active');
    const effective = await repo.getSubscription(TENANT);
    assert.equal(effective?.planId, PLAN_IDS.growth, 'only the new plan is effective');
    const all = await repo.listSubscriptions();
    const tenantRows = all.filter((s) => s.tenantId === TENANT);
    assert.equal(tenantRows.length, 1, 'the retired row left the latest view — exactly one effective row');
    assert.equal(tenantRows[0].planId, PLAN_IDS.growth);
  });

  await check('billing: a pending_payment request does NOT replace the effective subscription (dash-08)', async () => {
    const repo = new InMemoryBillingRepository();
    await repo.subscribe(TENANT, PLAN_IDS.starter, 'monthly');
    const pending = await repo.subscribe(TENANT, PLAN_IDS.pro, 'monthly', 'ref-123', { status: 'pending_payment' });
    assert.equal(pending.status, 'pending_payment');
    assert.equal((await repo.getSubscription(TENANT))?.planId, PLAN_IDS.starter, 'effective unchanged');
    assert.equal((await repo.getLatestSubscription(TENANT))?.planId, PLAN_IDS.pro, 'latest view shows the pending request');
  });

  await check('billing: verifySubscriptionPayment promotes the pending row and retires the effective one', async () => {
    const repo = new InMemoryBillingRepository();
    await repo.subscribe(TENANT, PLAN_IDS.starter, 'monthly');
    await repo.subscribe(TENANT, PLAN_IDS.pro, 'monthly', 'ref-123', { status: 'pending_payment' });
    const verified = await repo.verifySubscriptionPayment(TENANT);
    assert.equal(verified.status, 'active');
    assert.equal(verified.planId, PLAN_IDS.pro);
    assert.equal((await repo.getSubscription(TENANT))?.planId, PLAN_IDS.pro);
    assert.equal((await repo.getSubscription(TENANT))?.paymentRef, 'ref-123');
  });

  await check('billing: verify with no pending request fails with 404', async () => {
    const repo = new InMemoryBillingRepository();
    await assert.rejects(() => repo.verifySubscriptionPayment(TENANT), (e: HttpException) => e.getStatus() === 404);
  });

  await check('billing: cancel ends the latest row and a second cancel fails with 409', async () => {
    const repo = new InMemoryBillingRepository();
    await repo.subscribe(TENANT, PLAN_IDS.starter, 'monthly');
    const cancelled = await repo.cancel(TENANT, 'closing shop');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.cancelReason, 'closing shop');
    await assert.rejects(() => repo.cancel(TENANT, 'again'), (e: HttpException) => e.getStatus() === 409);
  });

  await check('billing: cancel with no subscription at all fails with 404', async () => {
    const repo = new InMemoryBillingRepository();
    await assert.rejects(() => repo.cancel(TENANT, 'x'), (e: HttpException) => e.getStatus() === 404);
  });
}
