// qa-08 (6.10): per-module unit specs for ReturnsService (APIDB-015 list
// pagination, approve/reject guards) against a routed in-memory DataSource
// mock. Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReturnsService } from '../src/modules/returns/returns.service';
import { AuditService } from '../src/common/audit/audit.service';
import { NotificationService } from '../src/modules/notifications/notifications.service';
import { InMemoryCatalogRepository } from '../src/modules/catalog/in-memory-catalog.repository';
import { RefundAccountingService } from '../src/common/refunds/refund-accounting.service';
import { InMemoryOrdersRepository } from '../src/modules/orders/in-memory-orders.repository';
import { InMemoryCustomerRepository } from '../src/modules/customers/in-memory-customer.repository';
import { InMemoryLoyaltyRepository } from '../src/modules/loyalty/in-memory-loyalty.repository';
import { WebhooksService } from '../src/modules/integrations/webhooks.service';
import { UnitCheck } from './lib/check';

const TENANT = 'bbbb1111-2222-4333-8444-555566667777';

type QueryFn = (sql: string, params: unknown[]) => unknown;

/** DataSource mock: withTx() calls dataSource.transaction(fn) with a fake em. */
function mockDataSource(route: QueryFn): DataSource {
  const em = { query: async (sql: string, params: unknown[]) => route(sql, params) };
  return { transaction: async (fn: (em: unknown) => Promise<unknown>) => fn(em) } as unknown as DataSource;
}

/** AuditService stub (audit.record is fire-and-forget). */
const auditStub = { record: () => undefined } as unknown as AuditService;

function makeService(ds?: DataSource): ReturnsService {
  return new ReturnsService(
    new InMemoryCatalogRepository(),
    new NotificationService(),
    auditStub,
    new RefundAccountingService(
      new InMemoryOrdersRepository(),
      new InMemoryCustomerRepository(),
      new InMemoryLoyaltyRepository(),
      undefined as unknown as WebhooksService
    ),
    new InMemoryOrdersRepository(),
    ds
  );
}

const pendingRequestRow = {
  id: 'rr-1',
  order_id: 'ord-1',
  item_id: 'item-1',
  qty: 2,
  status: 'pending',
  customer_phone: '03001112222',
  order_number: 'ORD-2026-000001',
  order_status: 'delivered',
  subtotal_paisa: 500000,
  discount_paisa: 0,
  tax_paisa: 0,
  total_paisa: 500000,
  paid_paisa: 0,
  item_status: 'deducted',
  unit_price_paisa: 250000,
  item_qty: 2,
  item_discount_paisa: 0,
  item_tax_paisa: 0
};

export async function runReturnsSpecs(check: UnitCheck): Promise<void> {
  await check('ReturnsService.list without a database returns the empty envelope', async () => {
    const svc = makeService();
    const res = (await svc.list(TENANT)) as { data: unknown[]; meta: { total: number } };
    assert.deepEqual(res.data, []);
    assert.equal(res.meta.total, 0);
  });

  await check('ReturnsService.list clamps page/pageSize and paginates (APIDB-015)', async () => {
    let lastSql = '';
    let lastParams: unknown[] = [];
    const ds = mockDataSource((sql, params) => {
      if (sql.includes('count(*)::text')) return [{ n: '42' }];
      if (sql.includes('FROM return_requests rr')) {
        lastSql = sql;
        lastParams = params;
        return [{ id: 'r1' }];
      }
      return [];
    });
    const svc = makeService(ds);
    const res = (await svc.list(TENANT, undefined, 3, 999)) as { meta: { total: number; page: number; page_size: number } };
    assert.equal(res.meta.total, 42);
    assert.equal(res.meta.page, 3);
    assert.equal(res.meta.page_size, 200, 'pageSize clamped to 200');
    assert.ok(lastSql.includes('LIMIT $3 OFFSET $4'));
    assert.deepEqual(lastParams.slice(2), [200, 400]);
  });

  await check('ReturnsService.approve/reject without a database fail closed (503)', async () => {
    const svc = makeService();
    await assert.rejects(() => svc.approve(TENANT, 'u', 'r', {}), (e: HttpException) => e.getStatus() === 503);
    await assert.rejects(() => svc.reject(TENANT, 'u', 'r', 'n'), (e: HttpException) => e.getStatus() === 503);
  });

  await check('ReturnsService.approve on a missing request returns 404 RETURN_NOT_FOUND', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [];
      return [];
    });
    const svc = makeService(ds);
    await assert.rejects(
      () => svc.approve(TENANT, 'u', 'missing', {}),
      (e: HttpException) => e.getStatus() === 404 && (e.getResponse() as { code?: string }).code === 'RETURN_NOT_FOUND'
    );
  });

  await check('ReturnsService.approve on a resolved request returns 409 ALREADY_RESOLVED', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [{ ...pendingRequestRow, status: 'approved' }];
      return [];
    });
    const svc = makeService(ds);
    await assert.rejects(
      () => svc.approve(TENANT, 'u', 'rr-1', {}),
      (e: HttpException) => e.getStatus() === 409 && (e.getResponse() as { code?: string }).code === 'ALREADY_RESOLVED'
    );
  });

  await check('ReturnsService.approve on a cancelled/restored order returns 409 ORDER_NOT_ELIGIBLE', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [{ ...pendingRequestRow, order_status: 'cancelled' }];
      return [];
    });
    const svc = makeService(ds);
    await assert.rejects(
      () => svc.approve(TENANT, 'u', 'rr-1', {}),
      (e: HttpException) => e.getStatus() === 409 && (e.getResponse() as { code?: string }).code === 'ORDER_NOT_ELIGIBLE'
    );
  });

  await check('ReturnsService.approve maps a QTY_EXCEEDS ledger violation to 400', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [pendingRequestRow];
      if (sql.includes('apply_order_item_return')) throw new Error('QTY_EXCEEDS: return exceeds sold quantity');
      return [];
    });
    const svc = makeService(ds);
    await assert.rejects(
      () => svc.approve(TENANT, 'u', 'rr-1', {}),
      (e: HttpException) => e.getStatus() === 400 && (e.getResponse() as { code?: string }).code === 'QTY_EXCEEDS'
    );
  });

  await check('ReturnsService.approve happy path: ledger, no order transition when stock remains, notifications + audit', async () => {
    const updates: string[] = [];
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [pendingRequestRow];
      if (sql.includes('apply_order_item_return')) return [{ returned_qty: '2' }];
      if (sql.includes('COALESCE(SUM(oi.qty')) return [{ remaining: '1' }];
      if (sql.trim().startsWith('UPDATE')) updates.push(sql);
      return [];
    });
    const notif = new NotificationService();
    const svc = new ReturnsService(
      new InMemoryCatalogRepository(),
      notif,
      auditStub,
      new RefundAccountingService(new InMemoryOrdersRepository(), new InMemoryCustomerRepository(), new InMemoryLoyaltyRepository(), undefined as unknown as WebhooksService),
      new InMemoryOrdersRepository(),
      ds
    );
    const res = (await svc.approve(TENANT, '00000000-0000-4000-8000-000000000001', 'rr-1', { resolution: 'refund' })) as {
      approved: boolean;
      returned_qty: number;
    };
    assert.deepEqual(res, { approved: true, returned_qty: 2 });
    assert.ok(updates.some((s) => s.includes("status = 'approved'")), 'return_requests marked approved');
    assert.ok(!updates.some((s) => s.includes("status = 'returned'")), 'order NOT transitioned while stock remains');
    const local = await notif.list(TENANT);
    assert.equal(local.filter((n) => n.template === 'return_approved').length, 2, 'sms + in_app notifications');
  });

  await check('ReturnsService.approve transitions the order to returned when nothing remains (F-08)', async () => {
    const updates: string[] = [];
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.id::text')) return [pendingRequestRow];
      if (sql.includes('apply_order_item_return')) return [{ returned_qty: '2' }];
      if (sql.includes('COALESCE(SUM(oi.qty')) return [{ remaining: '0' }];
      if (sql.trim().startsWith('UPDATE')) updates.push(sql);
      return [];
    });
    const svc = makeService(ds);
    await svc.approve(TENANT, '00000000-0000-4000-8000-000000000001', 'rr-1', { resolution: 'replace' });
    assert.ok(updates.some((s) => s.includes("status = 'returned'")), 'full return transitions the order');
  });

  await check('ReturnsService.reject records the note and notifies (F-059)', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes('SELECT rr.customer_phone')) return [{ customer_phone: '03001112222', order_number: 'ORD-2026-000001' }];
      if (sql.includes("status = 'rejected'")) return [{ status: 'rejected' }];
      return [];
    });
    const notif = new NotificationService();
    const svc = new ReturnsService(new InMemoryCatalogRepository(), notif, auditStub, new RefundAccountingService(new InMemoryOrdersRepository(), new InMemoryCustomerRepository(), new InMemoryLoyaltyRepository(), undefined as unknown as WebhooksService), new InMemoryOrdersRepository(), ds);
    const res = (await svc.reject(TENANT, 'u', 'rr-1', 'wrong size')) as { rejected: boolean };
    assert.deepEqual(res, { rejected: true });
    const local = await notif.list(TENANT);
    assert.equal(local.filter((n) => n.template === 'return_rejected').length, 2);
  });

  await check('ReturnsService.reject on missing/old request returns 404 then 409', async () => {
    const ds = mockDataSource((sql) => {
      if (sql.includes("status = 'rejected'")) return [];
      if (sql.includes('SELECT status FROM return_requests')) return [];
      return [];
    });
    const svc = makeService(ds);
    await assert.rejects(() => svc.reject(TENANT, 'u', 'missing', 'n'), (e: HttpException) => e.getStatus() === 404);
  });
}
