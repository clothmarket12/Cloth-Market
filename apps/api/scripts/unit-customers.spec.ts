// qa-08 (6.10): per-module unit specs for the customers module — lifecycle
// (cus-01 create/update/archive), spend bookkeeping (F-017/F-29) and merge
// against the in-memory CustomerRepository. Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { InMemoryCustomerRepository } from '../src/modules/customers/in-memory-customer.repository';
import { TypeOrmCustomerRepository } from '../src/modules/customers/typeorm-customer.repository';
import { UnitCheck } from './lib/check';

const TENANT = 'abab1111-2222-4333-8444-555566667777';

export async function runCustomersSpecs(check: UnitCheck): Promise<void> {
  await check('customers: upsertByPhone retries once when a concurrent insert wins the unique race (SYS2-DB-004)', async () => {
    // The 23505 surfaces only under a live race; emulate the exact contract
    // withTx relies on: dataSource.transaction(fn) runs fn(em) and the first
    // ON CONFLICT insert throws 23505 while the winner commits in between.
    let insertAttempts = 0;
    const row = {
      id: 'cus-retry-1',
      tenant_id: TENANT,
      name: 'Retry',
      phone: '03001234567',
      email: null,
      city: null,
      addresses: [] as string[],
      notes: null,
      total_orders: 0,
      total_spent_paisa: '0',
      last_order_at: null,
      created_at: new Date(),
      archived_at: null
    };
    const em = {
      query: async (sql: string) => {
        if (String(sql).includes('ON CONFLICT')) {
          insertAttempts += 1;
          if (insertAttempts === 1) {
            const err = new Error('duplicate key value violates unique constraint') as Error & { code: string };
            err.code = '23505';
            throw err;
          }
          return [row];
        }
        return [];
      }
    };
    const dataSource = {
      transaction: async (fn: (m: unknown) => Promise<unknown>) => fn(em)
    } as unknown as import('typeorm').DataSource;
    const repo = new TypeOrmCustomerRepository(dataSource);
    const rec = await repo.upsertByPhone(TENANT, { phone: '03001234567', name: 'Retry' });
    assert.equal(rec.id, 'cus-retry-1');
    assert.equal(insertAttempts, 2, 'exactly one retry after the 23505');
  });

  await check('customers: createCustomer rejects duplicate phones with PHONE_EXISTS (cus-01)', async () => {
    const repo = new InMemoryCustomerRepository();
    await repo.createCustomer(TENANT, { phone: '03001112222', name: 'Asma' });
    await assert.rejects(() => repo.createCustomer(TENANT, { phone: '03001112222', name: 'Dup' }), /PHONE_EXISTS/);
  });

  await check('customers: createCustomer stores the phone verbatim and defaults empty collections', async () => {
    const repo = new InMemoryCustomerRepository();
    const c = await repo.createCustomer(TENANT, { phone: '03001112222', email: 'a@b.c' });
    assert.equal(c.phone, '03001112222');
    assert.deepEqual(c.addresses, []);
    assert.equal(c.totalOrders, 0);
    assert.equal(c.totalSpentPaisa, 0);
    assert.equal(c.archivedAt, undefined);
  });

  await check('customers: upsertByPhone creates then updates without duplicating', async () => {
    const repo = new InMemoryCustomerRepository();
    await repo.upsertByPhone(TENANT, { phone: '03001112222', name: 'Asma', address: 'Lahore' });
    const updated = await repo.upsertByPhone(TENANT, { phone: '03001112222', name: 'Asma K.' });
    assert.equal(updated.name, 'Asma K.');
    assert.ok(updated.addresses.includes('Lahore'), 'previous address preserved');
    assert.equal((await repo.listCustomers(TENANT)).total, 1);
  });

  await check('customers: touchOnOrder accumulates totals and lastOrderAt', async () => {
    const repo = new InMemoryCustomerRepository();
    await repo.upsertByPhone(TENANT, { phone: '03001112222' });
    await repo.touchOnOrder(TENANT, '03001112222', 540000);
    await repo.touchOnOrder(TENANT, '03001112222', 120000);
    const c = await repo.findByPhone(TENANT, '03001112222');
    assert.equal(c?.totalOrders, 2);
    assert.equal(c?.totalSpentPaisa, 660000);
    assert.ok(c?.lastOrderAt);
  });

  await check('customers: reverseOnRefund decrements spend and optionally the order count (F-017)', async () => {
    const repo = new InMemoryCustomerRepository();
    await repo.upsertByPhone(TENANT, { phone: '03001112222' });
    await repo.touchOnOrder(TENANT, '03001112222', 100000);
    await repo.reverseOnRefund(TENANT, '03001112222', 100000, true);
    const c = await repo.findByPhone(TENANT, '03001112222');
    assert.equal(c?.totalSpentPaisa, 0);
    assert.equal(c?.totalOrders, 0);
    await repo.reverseOnRefund(TENANT, '03001112222', 999999999);
    assert.equal(c?.totalSpentPaisa, 0, 'never negative');
  });

  await check('customers: archive hides from the list but keeps the row findable', async () => {
    const repo = new InMemoryCustomerRepository();
    const c = await repo.createCustomer(TENANT, { phone: '03001112222' });
    assert.equal((await repo.listCustomers(TENANT)).total, 1);
    await repo.archiveCustomer(TENANT, c.id);
    assert.equal((await repo.listCustomers(TENANT)).total, 0);
    assert.equal((await repo.listCustomers(TENANT, undefined, 1, 10, true)).total, 1, 'includeArchived');
    assert.ok(await repo.findCustomer(TENANT, c.id));
    assert.equal((await repo.archiveCustomer(TENANT, 'missing-id')), false);
  });

  await check('customers: updateCustomer applies patches and clears fields on empty strings', async () => {
    const repo = new InMemoryCustomerRepository();
    const c = await repo.createCustomer(TENANT, { phone: '03001112222', email: 'a@b.c', city: 'Lahore', addresses: ['X'], notes: 'n1' });
    const updated = await repo.updateCustomer(TENANT, c.id, { email: '', city: null, addresses: [], notes: '' });
    assert.equal(updated?.email, undefined);
    assert.equal(updated?.city, undefined);
    assert.deepEqual(updated?.addresses, []);
    assert.equal(updated?.notes, undefined);
  });

  await check('customers: merge folds addresses/spend/orders into the kept row and removes the merged row', async () => {
    const repo = new InMemoryCustomerRepository();
    const keep = await repo.createCustomer(TENANT, { phone: '03001112222', addresses: ['Lahore'] });
    const drop = await repo.createCustomer(TENANT, { phone: '03003334444', addresses: ['Karachi', 'Lahore'], email: 'drop@x.y' });
    await repo.touchOnOrder(TENANT, '03003334444', 50000);
    const merged = await repo.merge(TENANT, keep.id, drop.id);
    assert.deepEqual(merged.addresses, ['Lahore', 'Karachi']);
    assert.equal(merged.email, 'drop@x.y');
    assert.equal(merged.totalSpentPaisa, 50000);
    assert.equal(merged.totalOrders, 1);
    assert.equal(await repo.findCustomer(TENANT, drop.id), undefined, 'merged row removed');
    assert.ok(merged.notes?.includes('merged from 03003334444'));
  });

  await check('customers: collection spend, refund reversal, detail and profile paths', async () => {
    const repo = new InMemoryCustomerRepository();
    const c = await repo.upsertByPhone(TENANT, { phone: '03001112222', name: 'Asma', address: 'Lahore' });
    await repo.touchOnOrder(TENANT, '03001112222', 100000);
    await repo.addSpendOnCollection(TENANT, '03001112222', 40000);
    assert.equal((await repo.findByPhone(TENANT, '03001112222'))?.totalSpentPaisa, 140000);
    await repo.reverseOnRefund(TENANT, '03001112222', 40000);
    assert.equal((await repo.findByPhone(TENANT, '03001112222'))?.totalSpentPaisa, 100000, 'refund reversal subtracts spend');
    const detail = await repo.findCustomerDetail(TENANT, c.id);
    assert.equal(detail?.id, c.id);
    const prof = await repo.updateProfile(TENANT, '03001112222', { email: 'a@b.co', city: 'Karachi' });
    assert.equal(prof?.email, 'a@b.co');
    assert.equal(prof?.city, 'Karachi');
    await assert.rejects(() => repo.merge(TENANT, c.id, 'missing-id'), /CUSTOMER_NOT_FOUND/);
  });

  await check('SYS-DB-003: customer controller create/update/archive resolve tenant scope', async () => {
    const { CustomersController } = await import('../src/modules/customers/customers.controller');
    const { runWithTenant: run } = await import('../src/common/tenant/tenant-context');
    const record = { id: 'c1', tenantId: TENANT, name: 'A', phone: '03001112222', addresses: [], totalOrders: 0, totalSpentPaisa: 0, createdAt: new Date().toISOString() };
    const repo = {
      createCustomer: async () => record,
      updateCustomer: async (_t: string, id: string, patch: Record<string, unknown>) => ({ ...record, id, ...patch }),
      archiveCustomer: async () => true
    } as any;
    const ctrl = new CustomersController(repo, { record: () => undefined } as any);
    await run({ tenantId: TENANT, userId: 'u1', role: 'owner', scoped: false }, async () => {
      assert.equal((await ctrl.create({ phone: '03001112222', name: 'A' } as any)).id, 'c1');
      assert.equal((await ctrl.update('c1', { name: 'B' } as any)).name, 'B');
      await assert.rejects(() => ctrl.update('c1', {} as any), (e: any) => e.getStatus() === 400);
      assert.deepEqual(await ctrl.archive('c1'), { archived: true });
    });
  });

  await check('SYS-DB-003: TypeORM counter UPDATEs target exactly one canonical row (LIMIT 1)', async () => {
    const { TypeOrmCustomerRepository } = await import('../src/modules/customers/typeorm-customer.repository');
    const sqls: string[] = [];
    const em = {
      query: async (sql: string) => {
        sqls.push(sql);
        return [];
      }
    };
    const ds = {
      isInitialized: true,
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    const repo = new TypeOrmCustomerRepository(ds as unknown as import('typeorm').DataSource);
    await repo.touchOnOrder(TENANT, '03001112222', 1234);
    await repo.addSpendOnCollection(TENANT, '03001112222', 500);
    await repo.reverseOnRefund(TENANT, '03001112222', 500, true);
    // normalizePhoneVariant (private) moved exactly one legacy variant row.
    await (repo as unknown as {
      normalizePhoneVariant: (m: unknown, t: string, p: string, raw: string) => Promise<void>;
    }).normalizePhoneVariant(em, TENANT, '03001112222', '+923001112222');
    const counterSqls = sqls.filter((s) => s.includes('WITH target AS'));
    assert.equal(counterSqls.length, 4, 'all four paths use the single-target CTE');
    for (const sql of counterSqls) {
      assert.match(sql, /LIMIT 1/, 'target selection is limited to one row');
      assert.match(sql, /UPDATE customers c[\s\S]*FROM target/, 'update joins the chosen row only');
    }
    const archiveDs = {
      isInitialized: true,
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb({ query: async () => [{ id: 'c1' }] })
    };
    const archiveRepo = new TypeOrmCustomerRepository(archiveDs as unknown as import('typeorm').DataSource);
    assert.equal(await archiveRepo.archiveCustomer(TENANT, 'c1'), true, 'archive returns true on a matched row');
    const entity = {
      id: 'c1', tenantId: TENANT, name: 'A', phone: '03001112222', email: null, city: null,
      addresses: [], notes: null, totalOrders: 0, totalSpentPaisa: 0, lastOrderAt: null,
      createdAt: new Date(), archivedAt: null
    };
    const entityRepo = {
      findOne: async () => entity,
      update: async (_where: unknown, patch: Record<string, unknown>) => { Object.assign(entity, patch); }
    };
    const updateDs = {
      isInitialized: true,
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb({ query: async () => [], getRepository: () => entityRepo })
    };
    const updateRepo = new TypeOrmCustomerRepository(updateDs as unknown as import('typeorm').DataSource);
    const updated = await updateRepo.updateCustomer(TENANT, 'c1', { name: 'B', city: 'Lahore' });
    assert.equal(updated?.id, 'c1');
    assert.equal(entity.name, 'B');
  });
}
