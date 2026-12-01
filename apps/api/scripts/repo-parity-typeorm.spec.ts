// ARCH-010 (6.3): TypeORM half of the repository parity contract suite.
// Runs the SAME contract runners as the in-memory half (repo-parity.spec.ts)
// against a live Postgres via DATABASE_URL — each case in its own scratch
// tenant (provisioned through PG_SUPER_URL, like the e2e suite), deleted at
// the end so no residue pollutes the dev/e2e database.
//
//   pnpm test:repo-parity:typeorm
//   (requires DATABASE_URL; the CI e2e job runs this after migrations.)

import * as assert from 'node:assert/strict';
import { config as loadEnv } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { createChecker } from './lib/check';
import { runBootGateCheck, runCatalogRepoContract, runOrdersRepoContract } from './repo-parity.spec';
import { TypeOrmOrdersRepository } from '../src/modules/orders/typeorm-orders.repository';
import { TypeOrmCatalogRepository } from '../src/modules/catalog/typeorm-catalog.repository';
import { TypeOrmBillingRepository } from '../src/modules/billing/typeorm-billing.repository';
import { PlanEntity } from '../src/modules/billing/entities/plan.entity';
import { SubscriptionEntity } from '../src/modules/billing/entities/subscription.entity';
import { TypeOrmCustomerRepository } from '../src/modules/customers/typeorm-customer.repository';
import { CustomerEntity } from '../src/modules/customers/entities/customer.entity';
import { TypeOrmLoyaltyRepository } from '../src/modules/loyalty/typeorm-loyalty.repository';
import { TypeOrmShippingRepository } from '../src/modules/shipping/typeorm-shipping.repository';
import { ShippingZoneEntity } from '../src/modules/shipping/entities/shipping-zone.entity';
import { ShipmentEntity } from '../src/modules/shipping/entities/shipment.entity';
import { CourierProviderEntity } from '../src/modules/shipping/entities/courier-provider.entity';
import { assertSubscriptionActive } from '../src/common/billing/subscription-gate';
import { PosService } from '../src/modules/pos/pos.service';
import { NotificationService } from '../src/modules/notifications/notifications.service';
import { StockMovementEntity } from '../src/modules/catalog/entities/stock-movement.entity';
import { ProductEntity } from '../src/modules/catalog/entities/product.entity';
import { VariantEntity } from '../src/modules/catalog/entities/variant.entity';
import { BarcodeEntity } from '../src/modules/catalog/entities/barcode.entity';
import { OrderEntity } from '../src/modules/orders/entities/order.entity';
import { OrderItemEntity } from '../src/modules/orders/entities/order-item.entity';
import { InvoiceEntity } from '../src/modules/orders/entities/invoice.entity';
import { PaymentEntity } from '../src/modules/orders/entities/payment.entity';
import { SnakeNamingStrategy } from '../src/database/snake-naming.strategy';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('test:repo-parity:typeorm requires DATABASE_URL (or .env DATABASE_URL) — refusing to run without a database.');
  process.exit(2);
}
// Same safety posture as the e2e suite: this is a destructive-write script.
{
  let dbName = '';
  try {
    dbName = new URL(DATABASE_URL).pathname.replace(/^\//, '');
  } catch {
    /* fall through to the guard below */
  }
  const safeName = /(_e2e|_test|e2e|test)$/i.test(dbName) || process.env.E2E_ALLOW_LOCAL_DB === '1';
  if (!safeName) {
    console.error(
      `Repository-parity (TypeORM) refuses database "${dbName}": the name must match _e2e/_test, or set E2E_ALLOW_LOCAL_DB=1 to explicitly allow a local development database.`
    );
    process.exit(2);
  }
}
const SUPER_URL = process.env.PG_SUPER_URL;

// Scratch tenants created by ensureTenants — cleaned up in exit cleanup.
const scratchTenants = new Set<string>();

async function superQuery(sql: string, params: unknown[] = []): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

async function superSelect<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    const res = await client.query(sql, params);
    return res.rows as T[];
  } finally {
    await client.end();
  }
}

async function ensureTenants(ids: string[]): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    for (const id of ids) {
      scratchTenants.add(id);
      await client.query(
        "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Parity Scratch Shop', 'approved') ON CONFLICT (id) DO NOTHING",
        [id, 'parity-' + id.slice(0, 8)]
      );
    }
  } finally {
    await client.end();
  }
}

async function cleanupScratchTenants(): Promise<void> {
  const ids = [...scratchTenants];
  if (ids.length === 0) return;
  // tenants has no ON DELETE CASCADE (migration 001), so drop the child rows
  // the parity cases create, in dependency order, then the tenants.
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    for (const table of [
      'checkout_idempotency',
      'stock_movements',
      'tenant_sequences',
      'order_items',
      'payments',
      'invoices',
      'orders',
      'shipments',
      'courier_providers',
      'shipping_zones',
      'loyalty_ledger',
      'subscriptions',
      'pos_carts',
      'notifications',
      'outbox_events',
      'customers',
      'variants',
      'products'
    ]) {
      await client.query('DELETE FROM ' + table + ' WHERE tenant_id = ANY($1::uuid[])', [ids]);
    }
    await client.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [ids]);
  } finally {
    await client.end();
  }
  scratchTenants.clear();
}

async function main(): Promise<void> {
  const checker = createChecker('=== Repository Parity: TypeORM (live Postgres) ===');
  const { check, finish } = checker;

  // order_items.variant_id has an FK to variants in Postgres, so the
  // restoreOrderItems parity case needs a real variant row.
  const seedVariant = async (tenantId: string): Promise<string> => {
    const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
    await client.connect();
    try {
      const rows: { id: string }[] = (await client.query(
        "INSERT INTO products (id, tenant_id, name, status, tax_class) VALUES (gen_random_uuid(), $1::uuid, 'Parity Seed Product', 'active', 'std') RETURNING id::text AS id",
        [tenantId]
      )).rows;
      const inserted: { id: string }[] = (await client.query(
        'INSERT INTO variants (id, product_id, tenant_id, sku, price_paisa, stock, low_stock_threshold) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, 100000, 5, 0) RETURNING id::text AS id',
        [rows[0].id, tenantId, 'PARITY-SEED-' + randomUUID().slice(0, 8).toUpperCase()]
      )).rows;
      return inserted[0].id;
    } finally {
      await client.end();
    }
  };

  const dataSource = new DataSource({
    type: 'postgres',
    url: DATABASE_URL,
    entities: [
      ProductEntity, VariantEntity, StockMovementEntity, BarcodeEntity,
      OrderEntity, OrderItemEntity, InvoiceEntity, PaymentEntity,
      // SYS2-TST-003: the money-path SQL repos exercised by the parity cases.
      PlanEntity, SubscriptionEntity, CustomerEntity,
      ShippingZoneEntity, ShipmentEntity, CourierProviderEntity
    ],
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
    logging: false
  });
  await dataSource.initialize();

  try {
    await runOrdersRepoContract(
      check,
      () => new TypeOrmOrdersRepository(dataSource),
      { ensureTenants, seedVariant }
    );
    await runCatalogRepoContract(
      check,
      () => new TypeOrmCatalogRepository(dataSource, new NotificationService()),
      { ensureTenants }
    );
    // ---- SYS-DB-002: voidInvoice's ALREADY_VOIDED check is atomic with the
    // ---- transition (two concurrent voids => one success, one rejection).
    await check('SYS-DB-002: concurrent voids of one invoice — exactly one wins', async () => {
      const tenantId = randomUUID();
      await ensureTenants([tenantId]);
      const repo = new TypeOrmOrdersRepository(dataSource);
      const order = await repo.addOrder({
        id: randomUUID(),
        tenantId,
        number: await repo.nextNumber(tenantId, 'ORD'),
        source: 'pos',
        status: 'confirmed',
        customerSnapshot: {},
        subtotalPaisa: 1000,
        discountPaisa: 0,
        taxPaisa: 0,
        shippingPaisa: 0,
        totalPaisa: 1000,
        paidPaisa: 1000,
        codFlag: false,
        payments: [],
        items: [],
        timeline: [{ status: 'confirmed', at: new Date().toISOString(), by: 'u' }],
        createdAt: new Date().toISOString()
      });
      const invoice = await repo.addInvoice({
        id: randomUUID(),
        tenantId,
        orderId: order.id,
        type: 'sale',
        number: await repo.nextNumber(tenantId, 'INV'),
        totalPaisa: 1000,
        taxBreakdown: [],
        voided: false,
        createdAt: new Date().toISOString()
      });
      const results = await Promise.allSettled([
        repo.voidInvoice(tenantId, invoice.id, 'first'),
        repo.voidInvoice(tenantId, invoice.id, 'second')
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      assert.equal(fulfilled.length, 1, 'exactly one void commits');
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      const reason = rejected?.reason as { message?: string } | string | undefined;
      assert.match(String(typeof reason === 'string' ? reason : reason?.message ?? reason), /ALREADY_VOIDED/, 'loser sees ALREADY_VOIDED');
    });

    // ---- SYS-DB-003: the normalized-phone uniqueness (migration 077) rejects
    // ---- a second spelling of the same number.
    await check('SYS-DB-003: normalized phone is unique per tenant', async () => {
      const tenantId = randomUUID();
      await ensureTenants([tenantId]);
      await superQuery('INSERT INTO customers (tenant_id, name, phone) VALUES ($1, $2, $3)', [
        tenantId,
        'Canonical',
        '03001234567'
      ]);
      await assert.rejects(
        () =>
          superQuery('INSERT INTO customers (tenant_id, name, phone) VALUES ($1, $2, $3)', [
            tenantId,
            'Variant',
            '+923001234567'
          ]),
        (err: { code?: string }) => err?.code === '23505',
        'variant spelling of the same normalized phone must be rejected'
      );
    });

    // ---- SYS-DB-006: nextNumber() must set app.tenant_id itself. A second
    // ---- pool guarantees the first statement of the call runs on a connection
    // ---- that never saw the GUC set by an earlier call in this process; with
    // ---- FORCE-RLS on tenant_sequences (migration 031) the INSERT inside
    // ---- next_tenant_seq fails closed (42501) unless scope() ran first.
    await check('SYS-DB-006: nextNumber sets the tenant GUC itself (works first in a fresh transaction)', async () => {
      const tenantId = randomUUID();
      await ensureTenants([tenantId]);
      const fresh = new DataSource({
        type: 'postgres',
        url: DATABASE_URL,
        entities: [ProductEntity, VariantEntity, StockMovementEntity, BarcodeEntity, OrderEntity, OrderItemEntity, InvoiceEntity, PaymentEntity],
        namingStrategy: new SnakeNamingStrategy(),
        synchronize: false,
        logging: false
      });
      await fresh.initialize();
      try {
        const repo = new TypeOrmOrdersRepository(fresh);
        const n = await repo.nextNumber(tenantId, 'ORD');
        assert.match(n, /^ORD-\d{4}-\d{6}$/, 'sequence allocated on a fresh connection: ' + n);
      } finally {
        await fresh.destroy();
      }
    });

    // ---- SYS2-DB-003: a cart mutation must not resurrect a cart a checkout
    // completed. hold() loads a stale 'open' row, then the guarded UPDATE
    // matches zero rows against the real DB and answers 409 CART_COMPLETED.
    await check('SYS2-DB-003: cart mutation cannot flip a completed cart back to open/held', async () => {
      const tenantId = randomUUID();
      await ensureTenants([tenantId]);
      const stub = {} as never;
      const pos = new PosService(
        stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, stub, dataSource
      );
      const cart = await pos.openCart(tenantId, 'parity-device', '00000000-0000-4000-8000-000000000001');
      // Simulate a checkout committing between loadCart and the mutation save.
      await superQuery("UPDATE pos_carts SET status = 'completed' WHERE id = $1 AND tenant_id = $2", [cart.id, tenantId]);
      await assert.rejects(
        () => pos.hold(tenantId, cart.id),
        (e: { getStatus?: () => number }) => e.getStatus?.() === 409,
        'hold on a completed cart is a 409, never a status resurrection'
      );
      const after = await superSelect<{ status: string }>(
        'SELECT status FROM pos_carts WHERE id = $1 AND tenant_id = $2',
        [cart.id, tenantId]
      );
      assert.equal(after[0].status, 'completed', 'DB status unchanged');
      // An open cart still mutates normally.
      await superQuery("UPDATE pos_carts SET status = 'open' WHERE id = $1 AND tenant_id = $2", [cart.id, tenantId]);
      const held = await pos.hold(tenantId, cart.id);
      assert.equal(held.status, 'held');
      const resumed = await pos.resume(tenantId, cart.id);
      assert.equal(resumed.status, 'open');
    });

    // ---- SYS2-PERF-001: low-stock alerts are threshold-crossing events, not
    // one notification per sale of an already-low SKU.
    await check('SYS2-PERF-001: low-stock notification fires on the crossing only; repeats are suppressed', async () => {
      const tenantId = randomUUID();
      await ensureTenants([tenantId]);
      const outboxStub = { registerHandler: () => undefined, enqueue: async () => undefined, kick: () => undefined };
      const notifications = new NotificationService(dataSource, outboxStub as never, undefined);
      const catalog = new TypeOrmCatalogRepository(dataSource, notifications);
      const product = await catalog.createProduct(tenantId, {
        name: 'Low Stock Parity',
        taxClass: 'std',
        status: 'active',
        variants: [{ sku: 'LOW-' + randomUUID().slice(0, 8).toUpperCase(), pricePaisa: 1000, stock: 6, lowStockThreshold: 5 }]
      });
      const variantId = product.variants[0].id;
      const staff = '00000000-0000-4000-8000-000000000001';
      const countLow = async (): Promise<number> => {
        const rows = await superSelect<{ n: string }>(
          "SELECT count(*)::text AS n FROM notifications WHERE tenant_id = $1 AND template = 'low_stock'",
          [tenantId]
        );
        return Number(rows[0].n);
      };
      await catalog.adjustStocks(tenantId, [{ variantId, delta: -2, reason: 'sale' }], staff);
      assert.equal(await countLow(), 1, '6 -> 4 crosses threshold 5: one alert');
      await catalog.adjustStocks(tenantId, [{ variantId, delta: -1, reason: 'sale' }], staff);
      assert.equal(await countLow(), 1, '4 -> 3 is already below threshold: no second alert');
      // Restock above, then cross again: a new crossing alerts.
      await catalog.adjustStocks(tenantId, [{ variantId, delta: 5, reason: 'received' }], staff);
      await catalog.adjustStocks(tenantId, [{ variantId, delta: -3, reason: 'sale' }], staff);
      assert.equal(await countLow(), 2, 'a fresh crossing after restock alerts again');
    });

    // ---- SYS2-DB-001 / SYS2-DB-002 / SYS2-DB-006: the request-time
    // subscription gate's state matrix against a real Postgres.
    const planRows = await superSelect<{ id: string }>(
      'SELECT id::text AS id FROM plans WHERE active ORDER BY monthly_price_paisa ASC LIMIT 2'
    );
    assert.ok(planRows.length >= 1, 'migrations must seed at least one active plan');
    const planA = planRows[0].id;
    const planB = (planRows[1] ?? planRows[0]).id;
    const stateOf = async (tenantId: string): Promise<string> => {
      const rows = await superSelect<{ state: string }>('SELECT tenant_subscription_state($1) AS state', [tenantId]);
      return rows[0]?.state;
    };
    const addSub = (tenantId: string, status: string, offset: string) =>
      superQuery(
        `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
         VALUES ($1, $2, 'monthly', $3::subscription_status, now() + $4::interval)`,
        [tenantId, planA, status, offset]
      );

    await check('SYS2-DB-001/002: tenant_subscription_state matrix (no rows/active/suspended/cancelled/pending)', async () => {
      const [none, active, expired, suspended, cancelledGrace, cancelledEnded] = Array.from({ length: 6 }, () => randomUUID());
      await ensureTenants([none, active, expired, suspended, cancelledGrace, cancelledEnded]);
      assert.equal(await stateOf(none), 'ok', 'no billing rows = unmetered/free shop');
      await addSub(active, 'active', '10 days');
      assert.equal(await stateOf(active), 'ok');
      await addSub(expired, 'active', '-1 day');
      assert.equal(await stateOf(expired), 'expired', 'ended paid period blocks');
      await addSub(suspended, 'suspended', '10 days');
      assert.equal(await stateOf(suspended), 'suspended');
      await addSub(cancelledGrace, 'cancelled', '10 days');
      assert.equal(await stateOf(cancelledGrace), 'ok', 'cancelled still inside its paid-through grace');
      await addSub(cancelledEnded, 'cancelled', '-1 day');
      assert.equal(await stateOf(cancelledEnded), 'cancelled', 'cancelled AFTER the grace ended must not fail open');

      // Pending-only (no entitlement) is not 'ok'.
      const pending = randomUUID();
      await ensureTenants([pending]);
      await addSub(pending, 'pending_payment', '10 days');
      assert.equal(await stateOf(pending), 'pending');

      // SYS2-DB-001 regression: a retired cancelled row with a future end must
      // not mask a suspended live subscription.
      const superseded = randomUUID();
      await ensureTenants([superseded]);
      await superQuery(
        `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end, created_at)
         VALUES ($1, $2, 'yearly', 'cancelled', now() + interval '300 days', now() - interval '10 days')`,
        [superseded, planA]
      );
      await addSub(superseded, 'suspended', '10 days');
      assert.equal(await stateOf(superseded), 'suspended', 'suspended live row outranks a retired grace row');

      // A fresh active row outranks an older suspended row (a paying shop must
      // not be blocked by history).
      const reactivated = randomUUID();
      await ensureTenants([reactivated]);
      await superQuery(
        `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end, created_at)
         VALUES ($1, $2, 'monthly', 'suspended', now() - interval '10 days', now() - interval '20 days')`,
        [reactivated, planA]
      );
      await addSub(reactivated, 'active', '20 days');
      assert.equal(await stateOf(reactivated), 'ok', 'the authoritative active row wins');

      // assertSubscriptionActive maps each state onto the documented statuses.
      await assertSubscriptionActive(dataSource, active);
      await assert.rejects(
        () => assertSubscriptionActive(dataSource, suspended),
        (e: { getStatus?: () => number; getResponse?: () => { code?: string; state?: string } }) =>
          e.getStatus?.() === 403 && e.getResponse?.().code === 'SUBSCRIPTION_INACTIVE' && e.getResponse?.().state === 'suspended'
      );
      await assert.rejects(
        () => assertSubscriptionActive(dataSource, cancelledEnded),
        (e: { getStatus?: () => number; getResponse?: () => { code?: string; state?: string } }) =>
          e.getStatus?.() === 403 && e.getResponse?.().code === 'SUBSCRIPTION_INACTIVE' && e.getResponse?.().state === 'cancelled'
      );
      await assert.rejects(
        () =>
          assertSubscriptionActive(
            { isInitialized: true, query: async () => { throw new Error('db down'); } } as never,
            '11111111-1111-4111-8111-111111111111'
          ),
        (e: { getStatus?: () => number }) => e.getStatus?.() === 503,
        'fail closed when the state cannot be read'
      );
    });

    await check('SYS2-DB-001: subscribe() retires the superseded period end; gate follows the newest row', async () => {
      const T = randomUUID();
      await ensureTenants([T]);
      const billing = new TypeOrmBillingRepository(dataSource);
      const plans = await billing.listPlans();
      assert.ok(plans.length >= 1, 'listPlans returns the seeded active plans');
      const first = await billing.subscribe(T, planA, 'yearly');
      assert.equal(first.status, 'active');
      assert.equal((await billing.getSubscription(T))?.id, first.id);
      // Admin reassign yearly -> monthly: the retired yearly row must lose its
      // future period end or the gate's grace bucket resurrects it later.
      const second = await billing.subscribe(T, planB, 'monthly', 'ref-reassign', { reason: 'downgrade' });
      assert.equal(second.status, 'active');
      const retired = await superSelect<{ status: string; past: boolean }>(
        'SELECT status, current_period_end < now() AS past FROM subscriptions WHERE tenant_id = $1 AND id = $2',
        [T, first.id]
      );
      assert.equal(retired[0]?.status, 'cancelled');
      assert.equal(retired[0]?.past, true, 'retired row period end zeroed');
      assert.equal((await billing.getSubscription(T))?.id, second.id, 'effective row is the new subscription');
      assert.equal((await billing.getLatestSubscription(T))?.id, second.id);
      // Suspending the live row must now block (pre-079 the retired row masked it).
      await superQuery("UPDATE subscriptions SET status = 'suspended' WHERE tenant_id = $1 AND id = $2", [T, second.id]);
      assert.equal(await stateOf(T), 'suspended');
      // Pending capture -> verify -> cancel->ended covers the rest of the repo.
      const T2 = randomUUID();
      await ensureTenants([T2]);
      const pending = await billing.subscribe(T2, planA, 'monthly', 'ref-pending', { status: 'pending_payment' });
      assert.equal(pending.status, 'pending_payment');
      assert.equal(await stateOf(T2), 'pending', 'pending grants no entitlements');
      const verified = await billing.verifySubscriptionPayment(T2);
      assert.equal(verified.status, 'active');
      assert.equal(await stateOf(T2), 'ok');
      const cancelled = await billing.cancel(T2, 'changed mind');
      assert.equal(cancelled.status, 'cancelled');
      await superQuery("UPDATE subscriptions SET current_period_end = now() - interval '1 day' WHERE tenant_id = $1", [T2]);
      assert.equal(await stateOf(T2), 'cancelled');
      await assert.rejects(() => billing.verifySubscriptionPayment(T2), /NO_PENDING_SUBSCRIPTION/);
      // platform_list_subscriptions() lists only effective statuses; keep one
      // scratch tenant active so the admin listing path is exercised for real.
      const T3 = randomUUID();
      await ensureTenants([T3]);
      await billing.subscribe(T3, planA, 'monthly');
      const listed = await billing.listSubscriptions();
      assert.ok(Array.isArray(listed) && listed.some((s) => s.tenantId === T3), 'platform listing includes the active scratch tenant');
    });

    // ---- SYS2-DB-004 + TST-003: customer repository (normalized identity,
    // counters, lifecycle) against a real Postgres.
    await check('SYS2-DB-004: customers repo upserts by normalized phone, retries variant races, and updates counters', async () => {
      const T = randomUUID();
      await ensureTenants([T]);
      const cr = new TypeOrmCustomerRepository(dataSource);
      const a = await cr.upsertByPhone(T, { phone: '03001234567', name: 'Ali' });
      assert.equal(a.totalOrders, 0);
      const b = await cr.upsertByPhone(T, { phone: '+923001234567', name: 'Ali B' });
      assert.equal(b.id, a.id, 'variant spelling merges onto the same normalized row');
      assert.equal(b.name, 'Ali B');
      assert.equal((await cr.findByPhone(T, '03001234567'))?.id, a.id);
      assert.ok(await cr.findCustomer(T, a.id));
      assert.equal((await cr.listCustomers(T, 'Ali', 1, 10)).total, 1);
      await cr.touchOnOrder(T, '03001234567', 5000);
      assert.deepEqual((await cr.updateAddresses(T, '03001234567', ['Street 1']))?.addresses, ['Street 1']);
      assert.equal((await cr.updateProfile(T, '03001234567', { email: 'a@b.example', city: 'Lahore' }))?.email, 'a@b.example');
      await cr.addSpendOnCollection(T, '03001234567', 1000);
      let rec = await cr.findByPhone(T, '03001234567');
      assert.equal(rec?.totalSpentPaisa, 6000);
      assert.equal(rec?.totalOrders, 1);
      await cr.reverseOnRefund(T, '03001234567', 6000, true);
      rec = await cr.findByPhone(T, '03001234567');
      assert.equal(rec?.totalSpentPaisa, 0);
      assert.equal(rec?.totalOrders, 0, 'full reversal decrements the order counter');
      const detail = await cr.findCustomerDetail(T, a.id);
      assert.ok(detail && Array.isArray(detail.orders) && Array.isArray(detail.invoices));
      const created = await cr.createCustomer(T, { phone: '03009998888', name: 'C' });
      await assert.rejects(() => cr.createCustomer(T, { phone: '+923009998888', name: 'Twin' }), /PHONE_EXISTS/);
      assert.ok(await cr.updateCustomer(T, created.id, { name: 'C2', notes: 'n' }));
      assert.equal(await cr.archiveCustomer(T, created.id), true);
      assert.equal((await cr.listCustomers(T, undefined, 1, 10)).total, 1, 'archived row hidden by default');

      // SYS2-PERF-004: OFFSET pagination is deterministic — equal spend ties
      // break by ascending id (migration 078's index order).
      await cr.upsertByPhone(T, { phone: '03002220001' });
      await cr.upsertByPhone(T, { phone: '03002220002' });
      const ordered = (await cr.listCustomers(T, undefined, 1, 100)).data;
      for (let i = 1; i < ordered.length; i++) {
        const prev = ordered[i - 1];
        const next = ordered[i];
        assert.ok(
          prev.totalSpentPaisa > next.totalSpentPaisa ||
            (prev.totalSpentPaisa === next.totalSpentPaisa && prev.id < next.id),
          'customer list order is (totalSpentPaisa DESC, id ASC)'
        );
      }

      // Two concurrent first-orders with different spellings: migration 077's
      // normalized unique index used to surface a raw 23505. The expression
      // conflict target must merge both instead.
      const T2 = randomUUID();
      await ensureTenants([T2]);
      const raced = await Promise.allSettled([
        cr.upsertByPhone(T2, { phone: '03007654321', name: 'Race A' }),
        cr.upsertByPhone(T2, { phone: '+923007654321', name: 'Race B' })
      ]);
      const rejected = raced.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      assert.equal(rejected.length, 0, 'no 23505 aborts the checkout transaction: ' + rejected.map((r) => String(r.reason)).join(' | '));
      const count = await superSelect<{ n: string }>('SELECT count(*)::text AS n FROM customers WHERE tenant_id = $1', [T2]);
      assert.equal(Number(count[0].n), 1, 'exactly one normalized customer row');
    });

    // ---- SYS2-TST-003: loyalty repository (ledger math) with real SQL.
    await check('SYS2-TST-003: loyalty repo earns/redeems/reverses/claws back with exact balances', async () => {
      const T = randomUUID();
      await ensureTenants([T]);
      const lr = new TypeOrmLoyaltyRepository(dataSource);
      const phone = '03001112233';
      assert.equal((await lr.getConfig(T)).enabled, true);
      assert.equal(await lr.balance(T, phone), 0);
      await lr.earn(T, phone, 10, 'earn_order', randomUUID());
      assert.equal(await lr.balance(T, phone), 10);
      await lr.redeem(T, phone, 4, 'redeem_order', randomUUID());
      assert.equal(await lr.balance(T, phone), 6);
      const reversalRef = randomUUID();
      await lr.redeemReversal(T, phone, 4, reversalRef);
      await lr.redeemReversal(T, phone, 4, reversalRef); // idempotent per refId
      assert.equal(await lr.balance(T, phone), 10, 'redeem reversal is idempotent');
      await lr.clawback(T, phone, 10, 'order_cancelled', randomUUID());
      assert.equal(await lr.balance(T, phone), 0);
      assert.ok((await lr.history(T, phone)).length >= 4);
      await assert.rejects(() => lr.redeem(T, phone, 1, 'redeem_order', randomUUID()), /INSUFFICIENT_POINTS/);
      await assert.rejects(() => lr.earn(T, phone, 0, 'earn_order'), /INVALID_POINTS/);
    });

    // ---- SYS2-TST-003: shipping repository (zones + courier catalog).
    await check('SYS2-TST-003: shipping repo zone and courier provider CRUD is tenant-scoped', async () => {
      const T = randomUUID();
      const T2 = randomUUID();
      await ensureTenants([T, T2]);
      const sr = new TypeOrmShippingRepository(dataSource);
      const zone = await sr.upsertZone(T, { city: 'Lahore', areas: ['Gulberg'], chargePaisa: 150, deliveryDays: 2 });
      assert.equal(zone.city, 'Lahore');
      assert.equal((await sr.listZones(T)).length, 1);
      assert.equal((await sr.listZones(T2)).length, 0, 'other tenant sees no zones');
      assert.equal(await sr.findZone(T2, zone.id), undefined, 'cross-tenant zone lookup fails closed');
      const updated = await sr.updateZone(T, zone.id, { chargePaisa: 250, active: false });
      assert.equal(updated?.chargePaisa, 250);
      assert.equal((await sr.listZones(T)).length, 0, 'inactive zone hidden by default');
      assert.equal((await sr.listZones(T, false)).length, 1);
      const provider = await sr.upsertCourierProvider(T, { code: 'TCS', name: 'TCS Express', enabled: true, baseUrl: 'https://tcs.example' });
      assert.equal(provider.code, 'tcs');
      assert.equal((await sr.findCourierProvider(T, 'TCS'))?.id, provider.id);
      assert.equal((await sr.listCourierProviders(T)).length, 1);
      const off = await sr.updateCourierProvider(T, provider.id, { enabled: false });
      assert.equal(off?.enabled, false);
      assert.equal((await sr.listCourierProviders(T2)).length, 0);
      assert.equal(await sr.deleteZone(T, zone.id), true);
      assert.equal((await sr.listZones(T, false)).length, 0);
    });

    // The DEV-002 boot gate is DB-independent; run it here too so the e2e job
    // covers it even when the unit job is not executed in isolation.
    await runBootGateCheck(check);
  } finally {
    await cleanupScratchTenants();
    await dataSource.destroy();
    finish();
  }
}

void main().catch((err) => {
  console.error('repo-parity (TypeORM) failed:', err);
  process.exitCode = 1;
});
