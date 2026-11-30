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
    entities: [ProductEntity, VariantEntity, StockMovementEntity, BarcodeEntity, OrderEntity, OrderItemEntity, InvoiceEntity, PaymentEntity],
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
