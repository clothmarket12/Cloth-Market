// qa-08 (6.10): per-module unit specs for OrdersService — cancel (BR-05/
// BR-11 / F-25) and voidInvoice (F-09 / F-004) against the in-memory
// repository seams (NoopUnitOfWork = no DB). Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NoopUnitOfWork, UnitOfWork } from '../src/database/unit-of-work';
import { InMemoryOrdersRepository } from '../src/modules/orders/in-memory-orders.repository';
import { OrdersService } from '../src/modules/orders/orders.service';
import { InMemoryCatalogRepository } from '../src/modules/catalog/in-memory-catalog.repository';
import { InMemoryCustomerRepository } from '../src/modules/customers/in-memory-customer.repository';
import { InMemoryLoyaltyRepository } from '../src/modules/loyalty/in-memory-loyalty.repository';
import { computeCommissionBasisPaisa } from '../src/modules/shipping/shipping.service';
import { DEFAULT_LOYALTY_CONFIG } from '../src/modules/loyalty/loyalty.repository';
import { InvoiceRecord, OrderRecord } from '../src/modules/orders/orders.repository';
import { UnitCheck } from './lib/check';

const TENANT = 'aaaa1111-2222-4333-8444-555566667777';

function baseOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: randomUUID(),
    tenantId: TENANT,
    number: 'ORD-2026-000001',
    source: 'pos',
    status: 'confirmed',
    customerSnapshot: { phone: '03001112222' },
    subtotalPaisa: 500000,
    discountPaisa: 0,
    taxPaisa: 0,
    shippingPaisa: 0,
    totalPaisa: 500000,
    paidPaisa: 500000,
    codFlag: false,
    payments: [{ method: 'cash', amountPaisa: 500000 }],
    items: [],
    timeline: [{ status: 'confirmed', at: new Date().toISOString(), by: 'u' }],
    createdAt: new Date().toISOString(),
    ...overrides
  };
}

/** Seeds a product+variant and returns {variantId, stock}. */
async function seedVariant(catalog: InMemoryCatalogRepository, stock: number): Promise<{ variantId: string; stock: () => Promise<number> }> {
  const product = await catalog.createProduct(TENANT, {
    name: 'Kameez',
    taxClass: 'std',
    status: 'active',
    variants: [{ sku: 'ORD-SPEC-1', pricePaisa: 100000, stock, lowStockThreshold: 1 }]
  });
  const variantId = product.variants[0].id;
  return {
    variantId,
    stock: () => catalog.findVariant(TENANT, variantId).then((f) => f?.variant.stock ?? -1)
  };
}

export async function runOrdersSpecs(check: UnitCheck): Promise<void> {
  // SYS3-FIN-001: reverseCommission is prorated against the collected basis
  // and never over- or under-credits across sequential partial refunds.
  await check('reverseCommission prorates against paid, floors at zero, and accumulates across sequential refunds (SYS3-FIN-001)', async () => {
    const orders = new InMemoryOrdersRepository();
    const order = await orders.addOrder(
      baseOrder({ totalPaisa: 100000, paidPaisa: 100000, commissionPaisa: 1000 })
    );
    // 25% refund of a fully-paid order -> 25% of commission.
    const r1 = await orders.reverseCommission(TENANT, order.id, 25000);
    assert.equal(r1, 250);
    // Sequential second 25% refund prorates against the REMAINING commission
    // (conservative — never exceeds the original commission).
    const r2 = await orders.reverseCommission(TENANT, order.id, 25000);
    assert.equal(r2, 188);
    const after = await orders.findOrder(TENANT, order.id);
    assert.equal(after?.commissionPaisa, 562);
    // A refund larger than the remainder can never drive commission negative.
    const r3 = await orders.reverseCommission(TENANT, order.id, 99999999);
    const after2 = await orders.findOrder(TENANT, order.id);
    assert.ok((after2?.commissionPaisa ?? -1) >= 0);
    assert.ok(r3 > 0);
    // Unpaid order: the basis falls back to the order total.
    const unpaid = await orders.addOrder(
      baseOrder({ totalPaisa: 80000, paidPaisa: 0, commissionPaisa: 800 })
    );
    const r4 = await orders.reverseCommission(TENANT, unpaid.id, 40000);
    assert.equal(r4, 400, 'half of commission when half of the (unpaid-basis) total is refunded');
    // Non-positive refunds are a no-op.
    assert.equal(await orders.reverseCommission(TENANT, order.id, 0), 0);
    assert.equal(await orders.reverseCommission(TENANT, order.id, -5), 0);

    // SYS3-FIN-001: the caller's pre-refund snapshot WINS over the mutable
    // row — after a setPaidPaisa-style reduction the reversal must still be
    // proportional to what was actually collected, never the reduced value.
    const codOrder = await orders.addOrder(
      baseOrder({ totalPaisa: 100000, paidPaisa: 40000, commissionPaisa: 8000 })
    );
    // A half refund (40000) of an originally 80000-collected order:
    const half = await orders.reverseCommission(TENANT, codOrder.id, 40000, 80000);
    assert.equal(half, 4000, '50% of the collected amount reverses 50% of commission (snapshot basis)');
    // Without the snapshot the same call would use paid=40000 and reverse
    // the FULL 8000 — assert the divergence to pin the contract.
    const codOrder2 = await orders.addOrder(
      baseOrder({ totalPaisa: 100000, paidPaisa: 40000, commissionPaisa: 8000 })
    );
    const withoutSnapshot = await orders.reverseCommission(TENANT, codOrder2.id, 40000);
    assert.equal(withoutSnapshot, 8000, 'legacy no-snapshot path uses the mutable row (full reversal — the bug the snapshot fixes)');
  });

  await check('computeCommissionBasisPaisa: COD uses the COLLECTED amount, prepaid uses the total (SYS3-FIN-002)', () => {
    assert.equal(computeCommissionBasisPaisa(true, 80000, 100000), 80000, 'COD under-collection basis');
    assert.equal(computeCommissionBasisPaisa(true, 100000, 100000), 100000, 'COD fully collected');
    assert.equal(computeCommissionBasisPaisa(true, 120000, 100000), 100000, 'COD over-collection clamps to total');
    assert.equal(computeCommissionBasisPaisa(false, 0, 100000), 100000, 'prepaid uses the total');
  });

  await check('OrdersService.cancel restores only the unreturned deducted/reserved qty (BR-05)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const { variantId, stock } = await seedVariant(catalog, 0);
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const order = await orders.addOrder(
      baseOrder({
        paidPaisa: 0,
        items: [
          { variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 3, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 1 },
          { variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'restored', returnedQty: 1 },
          { variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'refunded', returnedQty: 1 }
        ]
      })
    );
    const res = await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    assert.equal(res.restoredItems, 2, 'only qty 3-1 = 2 restored');
    assert.equal(await stock(), 2);
    assert.equal(res.order.status, 'cancelled');
    const after = await orders.findOrder(TENANT, order.id);
    assert.ok(after?.items.every((i) => i.status === 'restored'), 'markItemsRestored flipped every line');
  });

  await check('OrdersService.cancel reverses paid spend + claws back loyalty points (F-017)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new InMemoryCustomerRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork, customers, loyalty);
    await customers.upsertByPhone(TENANT, { phone: '03001112222' });
    await customers.touchOnOrder(TENANT, '03001112222', 500000);
    await loyalty.earn(TENANT, '03001112222', 60, 'earn_order');
    const order = await orders.addOrder(baseOrder());
    await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    const customer = await customers.findByPhone(TENANT, '03001112222');
    assert.equal(customer?.totalSpentPaisa, 0, 'spend reversed');
    assert.equal(customer?.totalOrders, 0, 'order count decremented');
    const points = Math.floor(500000 / DEFAULT_LOYALTY_CONFIG.earnDivisorPaisa);
    assert.equal(await loyalty.balance(TENANT, '03001112222'), 60 - points, 'earn clawed back');
  });

  await check('OrdersService.cancel reverses redeemed points on unpaid COD orders (loy-04)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new InMemoryCustomerRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork, customers, loyalty);
    await customers.upsertByPhone(TENANT, { phone: '03001112222' });
    await loyalty.earn(TENANT, '03001112222', 10, 'earn_order');
    await loyalty.redeem(TENANT, '03001112222', 4, 'redeem_order');
    const order = await orders.addOrder(baseOrder({ paidPaisa: 0, codFlag: true, loyaltyRedeemedPaisa: 400 }));
    await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    assert.equal(await loyalty.balance(TENANT, '03001112222'), 10, '4 redeemed points credited back');
  });

  await check('SYS-API-002: cancel reverses the persisted POINT count, not paisa/current-rate', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new InMemoryCustomerRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork, customers, loyalty);
    await customers.upsertByPhone(TENANT, { phone: '03001112222' });
    // Earn 12 points, then spend 4 at a rate of 100 paisa/point (400 paisa).
    await loyalty.earn(TENANT, '03001112222', 12, 'earn_order');
    await loyalty.redeem(TENANT, '03001112222', 4, 'redeem_order');
    // The tenant later halves the rate. A paisa/current-rate reversal would
    // credit floor(400 / 50) = 8 points; the persisted count says 4.
    loyalty.setConfig(TENANT, { ...DEFAULT_LOYALTY_CONFIG, paisaPerPoint: 50 });
    const order = await orders.addOrder(
      baseOrder({ paidPaisa: 0, codFlag: true, loyaltyRedeemedPaisa: 400, loyaltyRedeemedPoints: 4 })
    );
    await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    assert.equal(await loyalty.balance(TENANT, '03001112222'), 12, 'exactly the 4 spent points are credited back');
  });

  await check('SYS-API-002: legacy order without loyalty_redeemed_points falls back to paisa/rate', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new InMemoryCustomerRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork, customers, loyalty);
    await customers.upsertByPhone(TENANT, { phone: '03001112222' });
    await loyalty.earn(TENANT, '03001112222', 12, 'earn_order');
    await loyalty.redeem(TENANT, '03001112222', 4, 'redeem_order');
    const order = await orders.addOrder(baseOrder({ paidPaisa: 0, codFlag: true, loyaltyRedeemedPaisa: 400 }));
    await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    assert.equal(await loyalty.balance(TENANT, '03001112222'), 12, 'legacy fallback at the unchanged default rate credits 4');
  });

  await check('OrdersService.cancel on an already-cancelled order throws INVALID_TRANSITION (BR-11)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const order = await orders.addOrder(baseOrder({ status: 'cancelled' }));
    await assert.rejects(() => svc.cancel(TENANT, order.id, 'again', 'u1'), /INVALID_TRANSITION/);
  });

  await check('OrdersService.voidInvoice restores stock, zeroes paid, transitions delivered -> returned', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new InMemoryCustomerRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork, customers, loyalty);
    const { variantId, stock } = await seedVariant(catalog, 0);
    const order = await orders.addOrder(
      baseOrder({
        status: 'delivered',
        items: [{ variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 2, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }]
      })
    );
    const invoice = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      orderId: order.id,
      type: 'sale',
      number: 'INV-2026-000001',
      totalPaisa: 200000,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    const voided: InvoiceRecord = await svc.voidInvoice(TENANT, invoice.id, 'duplicate', 'u1');
    assert.equal(voided.voided, true);
    assert.equal(await stock(), 2, 'stock restored');
    const after = await orders.findOrder(TENANT, order.id);
    assert.equal(after?.status, 'returned', 'delivered order returns');
    assert.equal(after?.paidPaisa, 0, 'payments marked refunded');
    assert.ok(after?.items.every((i) => i.status === 'restored'));
  });

  await check('OrdersService.voidInvoice transitions a non-delivered order to cancelled', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const order = await orders.addOrder(baseOrder({ status: 'confirmed', paidPaisa: 0 }));
    const invoice = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      orderId: order.id,
      type: 'sale',
      number: 'INV-2026-000002',
      totalPaisa: 0,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    await svc.voidInvoice(TENANT, invoice.id, 'mistake', 'u1');
    assert.equal((await orders.findOrder(TENANT, order.id))?.status, 'cancelled');
  });

  await check('OrdersService.voidInvoice is idempotent per key — replay skips a second stock restore', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const { variantId, stock } = await seedVariant(catalog, 0);
    const order = await orders.addOrder(
      baseOrder({
        status: 'confirmed',
        paidPaisa: 0,
        items: [{ variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }]
      })
    );
    const invoice = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      orderId: order.id,
      type: 'sale',
      number: 'INV-2026-000003',
      totalPaisa: 100000,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    const key = randomUUID();
    const hash = 'h1';
    const first = await svc.voidInvoice(TENANT, invoice.id, 'dup', 'u1', { key, requestHash: hash });
    const replay = await svc.voidInvoice(TENANT, invoice.id, 'dup', 'u1', { key, requestHash: hash });
    assert.equal(first.voided, true);
    assert.equal(replay, first, 'replay returns the stored result');
    assert.equal(await stock(), 1, 'stock restored exactly once');
    // The order was cancelled on the first pass; the replay must not touch it.
    assert.equal((await orders.findOrder(TENANT, order.id))?.status, 'cancelled');
  });

  await check('AUD-C3-011: cancel enqueues order.refunded (paid) + order.cancelled webhooks', async () => {
    const calls: { event: string; data: Record<string, unknown> }[] = [];
    const webhooks = {
      dispatch: async (_tenant: string, event: string, data: Record<string, unknown>) => {
        calls.push({ event, data });
      }
    };
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const { variantId } = await seedVariant(catalog, 0);
    const svc = new OrdersService(
      orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork,
      undefined, undefined, webhooks as unknown as never
    );
    const order = await orders.addOrder(
      baseOrder({
        paidPaisa: 500000,
        items: [{ variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }]
      })
    );
    await svc.cancel(TENANT, order.id, 'customer request', 'u1');
    const refund = calls.find((c) => c.event === 'order.refunded');
    assert.ok(refund, 'cancel of a paid order emits order.refunded');
    assert.equal(refund!.data.order, order.number);
    assert.equal(refund!.data.amount_paisa, 500000);
    assert.ok(calls.some((c) => c.event === 'order.cancelled'), 'cancellation event emitted');
  });

  await check('AUD-C3-011: voidInvoice enqueues order.refunded (paid) + invoice.voided webhooks', async () => {
    const calls: { event: string; data: Record<string, unknown> }[] = [];
    const webhooks = {
      dispatch: async (_tenant: string, event: string, data: Record<string, unknown>) => {
        calls.push({ event, data });
      }
    };
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const { variantId } = await seedVariant(catalog, 0);
    const svc = new OrdersService(
      orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork,
      undefined, undefined, webhooks as unknown as never
    );
    const order = await orders.addOrder(
      baseOrder({
        status: 'confirmed',
        paidPaisa: 100000,
        items: [{ variantId, name: 'Kameez', sku: 'ORD-SPEC-1', qty: 1, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }]
      })
    );
    const invoice = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      orderId: order.id,
      type: 'sale',
      number: 'INV-2026-000009',
      totalPaisa: 100000,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    await svc.voidInvoice(TENANT, invoice.id, 'mistake', 'u1');
    const refund = calls.find((c) => c.event === 'order.refunded');
    assert.ok(refund, 'void of a paid invoice emits order.refunded');
    assert.equal(refund!.data.amount_paisa, 100000);
    assert.ok(calls.some((c) => c.event === 'invoice.voided'), 'invoice.voided event emitted');
  });

  await check('OrdersService.voidInvoice rejects non-sale invoices and double voids (repository guards)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const credit = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      type: 'credit',
      number: 'CN-2026-000001',
      totalPaisa: 0,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    await assert.rejects(() => svc.voidInvoice(TENANT, credit.id, 'why', 'u1'), /CANNOT_VOID_CREDIT_NOTE/);
    const sale = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      type: 'sale',
      number: 'INV-2026-000004',
      totalPaisa: 0,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    await svc.voidInvoice(TENANT, sale.id, 'once', 'u1');
    await assert.rejects(() => svc.voidInvoice(TENANT, sale.id, 'twice', 'u1'), /ALREADY_VOIDED/);
  });

  // AUD-C1-013: voidInvoice must serialize with concurrent return approvals by
  // taking the order row lock BEFORE it reads returnedQty/paidPaisa. The old
  // unlocked read let a partial return commit in the gap: the void restored the
  // full unreturned qty on top of the return's own restock (stock inflation) and
  // reversed spend/loyalty twice from the stale snapshot.
  await check('AUD-C1-013: voidInvoice locks the order row before restoring stock (races a partial return)', async () => {
    class RaceOrdersRepository extends InMemoryOrdersRepository {
      lockReads = 0;
      private fired = false;
      private onLockedRead?: () => Promise<void>;
      private onUnlockedRead?: () => Promise<void>;
      arm(handlers: { onLockedRead?: () => Promise<void>; onUnlockedRead?: () => Promise<void> }): void {
        this.onLockedRead = handlers.onLockedRead;
        this.onUnlockedRead = handlers.onUnlockedRead;
      }
      async findOrderForUpdate(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
        this.lockReads += 1;
        // A concurrent return commits BEFORE the lock is granted; once the
        // void holds the row lock it must observe that committed state.
        if (!this.fired && this.onLockedRead) {
          this.fired = true;
          await this.onLockedRead();
        }
        return super.findOrderForUpdate(tenantId, orderId);
      }
      async findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
        const snapshot = await super.findOrder(tenantId, orderId);
        if (!this.fired && this.onUnlockedRead) {
          // Stale snapshot for the old unlocked-read path: clone BEFORE the
          // concurrent return lands, then let it mutate the live row. Later
          // internal reads (transition/markItemsRestored) must keep the
          // in-memory repo's live-reference semantics.
          this.fired = true;
          const clone = snapshot
            ? {
                ...snapshot,
                items: snapshot.items.map((i) => ({ ...i })),
                payments: snapshot.payments.map((p) => ({ ...p }))
              }
            : undefined;
          await this.onUnlockedRead();
          return clone;
        }
        return snapshot;
      }
    }

    class RecordingCustomers extends InMemoryCustomerRepository {
      readonly refunds: number[] = [];
      async reverseOnRefund(
        tenantId: string,
        phone: string,
        refundPaisa: number,
        decrementOrderCount = false
      ): Promise<void> {
        this.refunds.push(refundPaisa);
        return super.reverseOnRefund(tenantId, phone, refundPaisa, decrementOrderCount);
      }
    }

    const orders = new RaceOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const customers = new RecordingCustomers();
    const svc = new OrdersService(
      orders,
      catalog,
      new NoopUnitOfWork() as unknown as UnitOfWork,
      customers
    );
    const phone = '03001112222';
    const { variantId, stock } = await seedVariant(catalog, 0);
    await customers.upsertByPhone(TENANT, { phone });
    await customers.touchOnOrder(TENANT, phone, 200000);
    const order = await orders.addOrder(
      baseOrder({
        status: 'delivered',
        paidPaisa: 200000,
        items: [
          {
            variantId,
            name: 'Kameez',
            sku: 'ORD-SPEC-1',
            qty: 2,
            unitPricePaisa: 100000,
            discountPaisa: 0,
            taxPaisa: 0,
            status: 'deducted',
            returnedQty: 0
          }
        ]
      })
    );
    // Model a concurrent partial return of 1 unit that commits inside the
    // void's read window: one unit restocked, returnedQty bound to 1, and the
    // paid/spend bookkeeping reduced by half.
    const commitPartialReturn = async (): Promise<void> => {
      await catalog.adjustStocks(
        TENANT,
        [{ variantId, delta: 1, reason: 'return', note: 'partial return', refType: 'return', refId: randomUUID() }],
        'u2'
      );
      order.items[0].returnedQty = 1;
      order.paidPaisa = 100000;
      await customers.reverseOnRefund(TENANT, phone, 100000, true);
    };
    orders.arm({ onLockedRead: commitPartialReturn, onUnlockedRead: commitPartialReturn });

    const invoice = await orders.addInvoice({
      id: randomUUID(),
      tenantId: TENANT,
      orderId: order.id,
      type: 'sale',
      number: 'INV-2026-000010',
      totalPaisa: 200000,
      taxBreakdown: [],
      voided: false,
      createdAt: new Date().toISOString()
    });
    await svc.voidInvoice(TENANT, invoice.id, 'duplicate', 'u1');

    assert.equal(orders.lockReads, 1, 'voidInvoice takes the locking read exactly once');
    assert.equal(await stock(), 2, 'only the unreturned unit is restored (1 concurrent return + 1 void, not 3)');
    assert.equal(
      customers.refunds.reduce((sum, refund) => sum + refund, 0),
      200000,
      'spend reversed exactly once overall (return 100k + void 100k)'
    );
    assert.equal((await customers.findByPhone(TENANT, phone))?.totalSpentPaisa, 0);
    const after = await orders.findOrder(TENANT, order.id);
    assert.equal(after?.status, 'returned', 'delivered order returns');
    assert.equal(after?.items[0].returnedQty, 2, 'void finalizes the full restore');
  });

  // ---- ARCH-011 (6.4): fulfillCheckout + claim pass-throughs ----

  await check('OrdersService.fulfillCheckout creates order + invoice, links loyalty and attaches payments (ARCH-011)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const now = new Date().toISOString();
    const { order, invoice } = await svc.fulfillCheckout(TENANT, {
      id: randomUUID(),
      source: 'pos',
      status: 'confirmed',
      customerSnapshot: { phone: '03001112222' },
      subtotalPaisa: 100000,
      discountPaisa: 0,
      taxPaisa: 17000,
      shippingPaisa: 0,
      totalPaisa: 117000,
      paidPaisa: 117000,
      codFlag: false,
      payments: [{ method: 'cash', amountPaisa: 117000 }],
      items: [],
      timeline: [{ status: 'confirmed', at: now, by: 'u1' }],
      createdBy: 'u1',
      createdAt: now,
      loyaltyRedeemedPaisa: 0,
      taxBreakdown: [{ taxClass: 'std', rateBps: 1700, amountPaisa: 17000 }]
    });
    assert.ok(order.number.startsWith('ORD-'), 'order number allocated');
    assert.equal(order.totalPaisa, 117000);
    assert.equal(invoice.orderId, order.id);
    assert.equal(invoice.totalPaisa, 117000);
    const stored = await orders.findOrder(TENANT, order.id);
    assert.equal(stored?.payments[0]?.invoiceId, invoice.id, 'net payments attached to the invoice');
    assert.equal(stored?.loyaltyRedeemedPaisa ?? 0, 0, 'zero redemption leaves the column unset');
  });

  await check('OrdersService.fulfillCheckout persists loyalty redemption and skips empty payments (ARCH-011)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const now = new Date().toISOString();
    const { order } = await svc.fulfillCheckout(TENANT, {
      id: randomUUID(),
      source: 'storefront',
      status: 'pending',
      trackingToken: 'tok-123',
      customerSnapshot: { name: 'A', phone: '03001112222', address: 'Lahore' },
      subtotalPaisa: 50000,
      discountPaisa: 5000,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 45000,
      paidPaisa: 0,
      codFlag: true,
      payments: [],
      items: [],
      timeline: [{ status: 'pending', at: now, by: 'customer' }],
      createdAt: now,
      loyaltyRedeemedPaisa: 5000,
      taxBreakdown: []
    });
    const stored = await orders.findOrder(TENANT, order.id);
    assert.equal(stored?.loyaltyRedeemedPaisa, 5000, 'loy-01 linkage persisted');
    assert.equal(stored?.trackingToken, 'tok-123');
    assert.equal(stored?.codFlag, true);
  });

  await check('OrdersService claim pass-throughs delegate to the repository (ARCH-011)', async () => {
    const orders = new InMemoryOrdersRepository();
    const catalog = new InMemoryCatalogRepository();
    const svc = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const key = randomUUID();
    assert.equal(await svc.tryClaimCheckout(TENANT, key, 'h1'), true, 'first claim owns the key');
    assert.equal(await svc.tryClaimCheckout(TENANT, key, 'h1'), false, 'second claim is refused');
    const receipt = { order: { number: 'ORD-1' } };
    await svc.completeCheckout(TENANT, key, 'ORD-1', receipt, 'h1');
    assert.equal(await orders.getCheckoutReplay(TENANT, key, 'h1'), receipt, 'completed response replays');
    await svc.releaseCheckout(TENANT, key);
  });
}
