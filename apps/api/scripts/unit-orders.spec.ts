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
}
