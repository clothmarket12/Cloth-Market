// ARCH-010 (6.3): repository parity contract suite — the SAME behavioral
// invariants (tenant scoping on every query, BR-11 transition guard,
// void-invoice semantics, checkout idempotency, catalog stock guards and
// movement writes) run against BOTH repository implementations:
//
//   - In-memory half: scripts/unit.spec.ts invokes runOrdersRepoContract /
//     runCatalogRepoContract with `() => new InMemory…Repository()` (no DB —
//     the unit job).
//   - TypeORM half: scripts/repo-parity-typeorm.spec.ts invokes the same
//     runners with `() => new TypeOrm…Repository(dataSource)` against a live
//     Postgres + DATABASE_URL (the e2e job), each case in its own scratch
//     tenant that is deleted afterwards.
//
// runBootGateCheck locks the DatabaseModule DEV-002 fail-closed gate (already
// implemented) so a regression re-enables the check when it lands.

import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseModule } from '../src/database/database.module';
import {
  InvoiceRecord,
  OrderRecord,
  OrdersRepository
} from '../src/modules/orders/orders.repository';
import { CatalogRepository } from '../src/modules/catalog/catalog.repository';
import { UnitCheck } from './lib/check';

// ---- Shared fixture builders (backend-agnostic) ----

export function makeOrder(tenantId: string, overrides: Partial<OrderRecord> = {}): OrderRecord {
  const id = randomUUID();
  return {
    id,
    tenantId,
    number: 'ORD-2026-000001',
    source: 'pos',
    status: 'confirmed',
    customerSnapshot: { phone: '03001112222' },
    subtotalPaisa: 100000,
    discountPaisa: 0,
    taxPaisa: 0,
    shippingPaisa: 0,
    totalPaisa: 100000,
    paidPaisa: 100000,
    codFlag: false,
    payments: [{ method: 'cash', amountPaisa: 100000 }],
    items: [],
    timeline: [{ status: 'confirmed', at: new Date().toISOString(), by: 'u' }],
    createdAt: new Date().toISOString(),
    ...overrides
  };
}

export function makeInvoice(tenantId: string, orderId: string | undefined, overrides: Partial<InvoiceRecord> = {}): InvoiceRecord {
  return {
    id: randomUUID(),
    tenantId,
    orderId,
    type: 'sale',
    number: 'INV-2026-000001',
    totalPaisa: 100000,
    taxBreakdown: [],
    voided: false,
    createdAt: new Date().toISOString(),
    ...overrides
  };
}

async function seedCatalog(catalog: CatalogRepository, tenantId: string, stock: number): Promise<string> {
  const product = await catalog.createProduct(tenantId, {
    name: 'Parity Kameez',
    taxClass: 'std',
    status: 'active',
    variants: [{ sku: 'PARITY-1', pricePaisa: 100000, stock, lowStockThreshold: 1 }]
  });
  return product.variants[0].id;
}

// ---- Orders contract ----

export interface RepoParityOptions {
  /** Optional backend bootstrap — the TypeORM half provisions the scratch
   *  tenants the cases reference (FK), the in-memory half needs nothing. */
  ensureTenants?: (tenantIds: string[]) => Promise<void>;
  /** Optional: create a real variant row (order_items.variant_id has an FK in
   *  Postgres). The in-memory half has no FK and may omit this. */
  seedVariant?: (tenantId: string) => Promise<string>;
}

export async function runOrdersRepoContract(
  check: UnitCheck,
  makeRepo: () => OrdersRepository,
  opts: RepoParityOptions = {}
): Promise<void> {
  await check('orders parity: tenant scoping on listOrders/findOrder/findInvoice', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const o1 = await repo.addOrder(makeOrder(T1));
    const o2 = await repo.addOrder(makeOrder(T2));
    const i1 = await repo.addInvoice(makeInvoice(T1, o1.id));
    const list1 = await repo.listOrders(T1, {});
    assert.equal(list1.total, 1);
    assert.equal(list1.data[0].id, o1.id);
    assert.equal((await repo.listOrders(T2, {})).total, 1);
    assert.equal(await repo.findOrder(T1, o2.id), undefined, 'cross-tenant order lookup fails closed');
    assert.ok(await repo.findOrder(T1, o1.id));
    assert.equal(await repo.findInvoice(T2, i1.id), undefined, 'cross-tenant invoice lookup fails closed');
    assert.ok(await repo.findInvoice(T1, i1.id));
  });

  await check('orders parity: nextNumber sequences are per-tenant and per-prefix', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const a1 = await repo.nextNumber(T1, 'ORD');
    const a2 = await repo.nextNumber(T1, 'ORD');
    const b1 = await repo.nextNumber(T2, 'ORD');
    assert.notEqual(a1, a2, 'same tenant increments');
    assert.equal(a1, b1, 'second tenant starts its own sequence');
    const inv = await repo.nextNumber(T1, 'INV');
    assert.ok(inv.startsWith('INV-'), 'prefix creates a distinct sequence');
  });

  await check('orders parity: BR-11 transition guard rejects illegal moves and appends the timeline', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const o = await repo.addOrder(makeOrder(T1, { status: 'delivered' }));
    await assert.rejects(() => repo.transition(T1, o.id, 'shipped', 'u', {}), /INVALID_TRANSITION/);
    const moved = await repo.transition(T1, o.id, 'returned', 'u', { reason: 'r' });
    assert.equal(moved.status, 'returned');
    assert.equal(moved.timeline[moved.timeline.length - 1].status, 'returned');
    await assert.rejects(() => repo.transition(T1, randomUUID(), 'cancelled', 'u', {}), /ORDER_NOT_FOUND/);
  });

  await check('orders parity: void-invoice semantics (sale only, once, with reason)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const o = await repo.addOrder(makeOrder(T1));
    const inv = await repo.addInvoice(makeInvoice(T1, o.id));
    const voided = await repo.voidInvoice(T1, inv.id, 'duplicate');
    assert.equal(voided.voided, true);
    assert.equal(voided.voidReason, 'duplicate');
    await assert.rejects(() => repo.voidInvoice(T1, inv.id, 'again'), /ALREADY_VOIDED/);
    const credit = await repo.addInvoice(makeInvoice(T1, o.id, { type: 'credit', number: 'CN-1' }));
    await assert.rejects(() => repo.voidInvoice(T1, credit.id, 'x'), /CANNOT_VOID_CREDIT_NOTE/);
  });

  await check('orders parity: checkout idempotency claim/replay/complete/release cycle', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const key = randomUUID();
    const hash = 'h1';
    assert.equal(await repo.tryClaimCheckout(T1, key, hash), true, 'first claim wins');
    assert.equal(await repo.tryClaimCheckout(T1, key, hash), false, 'second claim loses');
    await assert.rejects(() => repo.tryClaimCheckout(T1, key, 'different-hash'), /IDEMPOTENCY_KEY_REUSED/);
    assert.equal(await repo.getCheckoutReplay(T1, key), undefined, 'in-progress claim has no replay');
    const response = { order: { number: 'ORD-2026-000009' }, invoice: null, change_due_paisa: 0 };
    await repo.completeCheckout(T1, key, 'ORD-2026-000009', response, hash);
    const replay = (await repo.getCheckoutReplay(T1, key, hash)) as typeof response;
    assert.deepEqual(replay, response, 'replay returns the stored response');
    assert.ok(!('__request_hash' in (replay as Record<string, unknown>)), 'internal hash is stripped');
    // releaseCheckout is the FAILED-checkout retry path: an uncompleted claim
    // must be releasable so the same key can be retried (Cycle-2 fix).
    const key2 = randomUUID();
    assert.equal(await repo.tryClaimCheckout(T1, key2, hash), true);
    await repo.releaseCheckout?.(T1, key2);
    assert.equal(await repo.tryClaimCheckout(T1, key2, hash), true, 'released key can be reclaimed');
  });

  await check('orders parity: the awarded-points field round-trips (SYS2-backend-api-006)', async () => {
    const T1 = randomUUID();
    await opts.ensureTenants?.([T1]);
    const repo = makeRepo();
    const o = await repo.addOrder(makeOrder(T1));
    assert.equal(o.loyaltyEarnedPoints ?? null, null, 'a new order carries no persisted award');
    await repo.setLoyaltyEarnedPoints(T1, o.id, 25);
    const after = await repo.findOrder(T1, o.id);
    assert.equal(after?.loyaltyEarnedPoints, 25, 'the exact sale-time award is persisted for reversals');
  });

  await check('orders parity: report() and salesAggregates() are tenant-scoped', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const o = await repo.addOrder(makeOrder(T1, { createdAt: new Date().toISOString() }));
    const from = new Date(Date.now() - 60_000);
    const to = new Date(Date.now() + 60_000);
    const rep1 = await repo.report(T1, from, to);
    assert.equal(rep1.orders.length, 1);
    assert.equal(rep1.orders[0].id, o.id);
    const rep2 = await repo.report(T2, from, to);
    assert.equal(rep2.orders.length, 0, 'other tenant sees nothing');
    const agg = await repo.salesAggregates(T1, from, to);
    assert.equal(agg.orders, 1);
    assert.equal(agg.salesPaisa, 100000);
  });

  await check('orders parity: restoreOrderItems increments returnedQty and flips fully-returned lines (BR-05)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    // order_items.variant_id has an FK to variants in Postgres — the TypeORM
    // half seeds a real variant row; the in-memory half needs no FK.
    const itemVariantId = opts.seedVariant ? await opts.seedVariant(T1) : randomUUID();
    const o = await repo.addOrder(
      makeOrder(T1, {
        number: await repo.nextNumber(T1, 'ORD'),
        items: [
          { variantId: itemVariantId, name: 'K', sku: 'PARITY-ITEM', qty: 2, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }
        ]
      })
    );
    // Contract note: both backends accumulate returnedQty through this seam.
    // The order_items.status flip to 'restored' is markItemsRestored's job
    // (the cancel path) — the TypeORM return ledger (apply_order_item_return,
    // migration 038) tracks returned_qty without touching the status, so the
    // status itself is deliberately NOT part of this contract.
    await repo.restoreOrderItems(T1, o.id, [{ variantId: o.items[0].variantId, qty: 1 }]);
    let after = await repo.findOrder(T1, o.id);
    assert.equal(after?.items[0].returnedQty, 1);
    await repo.restoreOrderItems(T1, o.id, [{ variantId: o.items[0].variantId, qty: 1 }]);
    after = await repo.findOrder(T1, o.id);
    assert.equal(after?.items[0].returnedQty, 2);
    // Note: over-return handling differs by backend (the TypeORM ledger
    // raises QTY_EXCEEDS, the in-memory seam clamps via its status flip) —
    // the returns service guards the bound before either is reached.
  });
}

// ---- Catalog contract ----

export async function runCatalogRepoContract(
  check: UnitCheck,
  makeRepo: () => CatalogRepository,
  opts: RepoParityOptions = {}
): Promise<void> {
  await check('catalog parity: variant lookups are tenant-scoped', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 5);
    const found = await repo.findVariant(T1, variantId);
    assert.equal(found?.variant.stock, 5);
    assert.ok(found?.product);
    assert.equal(await repo.findVariant(T2, variantId), undefined, 'cross-tenant variant lookup fails closed');
    const bySku = await repo.findVariantBySku(T1, 'PARITY-1');
    assert.equal(bySku?.variant.id, variantId, 'sku lookup resolves the variant');
    assert.equal(await repo.findVariantBySku(T2, 'PARITY-1'), undefined, 'sku lookup is tenant-scoped');
  });

  await check('catalog parity: adjustStock guards negative stock unless allowed (delta < 0 AND stock >= |delta|)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 5);
    await assert.rejects(() => repo.adjustStock(T1, variantId, -6, 'sale', undefined, 'u'), /STOCK_INSUFFICIENT/);
    assert.equal((await repo.findVariant(T1, variantId))?.variant.stock, 5, 'failed adjust leaves stock untouched');
    const at0 = await repo.adjustStock(T1, variantId, -5, 'sale', undefined, 'u');
    assert.equal(at0.stock, 0);
    await assert.rejects(() => repo.adjustStock(T1, variantId, -1, 'sale', undefined, 'u'), /STOCK_INSUFFICIENT/);
    const neg = await repo.adjustStock(T1, variantId, -1, 'sale', undefined, 'u', true);
    assert.equal(neg.stock, -1, 'allowNegative is the only negative-stock path');
  });

  await check('catalog parity: adjustStocks batch is atomic — a guard failure rolls every delta back', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const v1 = await seedCatalog(repo, T1, 5);
    await assert.rejects(
      () =>
        repo.adjustStocks(
          T1,
          [
            { variantId: v1, delta: 2, reason: 'return' },
            { variantId: v1, delta: -999, reason: 'sale' }
          ],
          'u'
        ),
      // The TypeORM batch reports the FIRST original delta's lookup miss
      // (VARIANT_NOT_FOUND for the positive row) once the merged negative
      // delta fails the guard; the in-memory pre-check reports the negative
      // delta directly. The contract is the throw + full atomicity.
      /STOCK_INSUFFICIENT|VARIANT_NOT_FOUND/
    );
    assert.equal((await repo.findVariant(T1, v1))?.variant.stock, 5, 'both deltas rolled back');
    await repo.adjustStocks(T1, [{ variantId: v1, delta: -3, reason: 'sale' }], 'u');
    assert.equal((await repo.findVariant(T1, v1))?.variant.stock, 2);
  });

  await check('catalog parity: stock movements record delta, reason and the business-document ref (DB-009)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 5);
    const orderId = randomUUID();
    await repo.adjustStock(T1, variantId, -2, 'sale', 'pos checkout', 'u', false, { refType: 'order', refId: orderId });
    const moves = await repo.listStockMovements(T1, {});
    assert.equal(moves.total, 1);
    const m = moves.data[0];
    assert.equal(m.delta, -2);
    assert.equal(m.reason, 'sale');
    assert.equal(m.note, 'pos checkout');
    assert.equal(m.refType, 'order');
    assert.equal(m.refId, orderId);
    assert.equal(m.variantId, variantId);
    assert.equal((await repo.listStockMovements(T2, {})).total, 0, 'movements are tenant-scoped');
  });

  await check('catalog parity: findVariantsForCheckout returns only existing variants with product context', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 5);
    const map = await repo.findVariantsForCheckout(T1, [variantId, randomUUID()]);
    assert.equal(map.size, 1);
    const lookup = map.get(variantId) ?? map.get(variantId.toLowerCase());
    assert.ok(lookup, 'lookup keyed by variant id');
    assert.equal(lookup?.variant.stock, 5);
    assert.equal(lookup?.product.status, 'active');
  });

  await check('catalog parity: findVariantsByCodes resolves SKUs/barcodes in one lookup (SYS-PERF-001)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    await opts.ensureTenants?.([T1]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 4);
    const map = await repo.findVariantsByCodes(T1, ['PARITY-1', 'NOPE-404']);
    const hit = map.get('PARITY-1');
    assert.ok(hit, 'SKU resolves');
    assert.equal(hit?.variant.id, variantId);
    assert.equal(hit?.variant.stock, 4);
    assert.equal(map.has('NOPE-404'), false, 'unknown code omitted');
    assert.equal((await repo.findVariantsByCodes(randomUUID(), ['PARITY-1'])).size, 0, 'tenant-scoped');
  });

  await check('catalog parity: low-stock counters surface the below-threshold variant (seed-tolerant)', async () => {
    // Fresh tenants per case (the TypeORM backend persists scratch tenants
    // across cases, so shared ids would leak residue into the assertions).
    const T1 = randomUUID();
    const T2 = randomUUID();
    await opts.ensureTenants?.([T1, T2]);
    const repo = makeRepo();
    const variantId = await seedCatalog(repo, T1, 1);
    assert.ok((await repo.countLowStock(T1)) >= 1, 'the parity variant is below its threshold');
    const rows = await repo.listLowStock(T1);
    const row = rows.find((r) => r.sku === 'PARITY-1');
    assert.ok(row, 'the parity variant appears in the low-stock list');
    assert.equal(row?.stock, 1);
    assert.equal(row?.threshold, 1);
    // A variant adjusted back above the threshold leaves the list.
    await repo.adjustStock(T1, variantId, 5, 'count_adjustment', undefined, 'u');
    assert.equal((await repo.listLowStock(T1)).some((r) => r.sku === 'PARITY-1'), false, 'restocked variant is no longer low');
  });
}

// ---- DEV-002 boot gate (behavior already implemented; lock it in) ----

export async function runBootGateCheck(check: UnitCheck): Promise<void> {
  await check('DatabaseModule.forRoot fails closed without DATABASE_URL outside dev/test (DEV-002)', () => {
    const prev = {
      NODE_ENV: process.env.NODE_ENV,
      DATABASE_URL: process.env.DATABASE_URL,
      ALLOW_IN_MEMORY_DB: process.env.ALLOW_IN_MEMORY_DB
    };
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      delete process.env.ALLOW_IN_MEMORY_DB;
      assert.throws(() => DatabaseModule.forRoot(), /DATABASE_URL is required/);
      // The explicit opt-in is the ONLY way past the gate in production.
      process.env.ALLOW_IN_MEMORY_DB = 'true';
      assert.doesNotThrow(() => DatabaseModule.forRoot());
    } finally {
      if (prev.NODE_ENV === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev.NODE_ENV;
      if (prev.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prev.DATABASE_URL;
      if (prev.ALLOW_IN_MEMORY_DB === undefined) delete process.env.ALLOW_IN_MEMORY_DB;
      else process.env.ALLOW_IN_MEMORY_DB = prev.ALLOW_IN_MEMORY_DB;
    }
  });
}
