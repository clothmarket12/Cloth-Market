// AUD-C1-048: first unit spec for the public API module so it registers in
// the coverage summary with a real floor. Covers the /pub/v1 controller's
// scope enforcement, the {data,total,meta} envelope, and PII redaction —
// against the in-memory repository seams.

import * as assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import { PublicApiController } from '../src/modules/public-api/public-api.controller';
import { InMemoryCatalogRepository } from '../src/modules/catalog/in-memory-catalog.repository';
import { InMemoryOrdersRepository } from '../src/modules/orders/in-memory-orders.repository';
import { runWithTenant, TenantContext } from '../src/common/tenant/tenant-context';
import { UnitCheck } from './lib/check';

const TENANT = 'ffff1111-2222-4333-8444-555566667777';

function ctx(scopes: string[] | undefined): TenantContext {
  return { tenantId: TENANT, userId: 'u-1', role: 'api', scoped: false, scopes };
}

export async function runPublicApiSpecs(check: UnitCheck): Promise<void> {
  await check('pub/v1: products list returns the {data,total,meta} envelope with pagination', async () => {
    const catalog = new InMemoryCatalogRepository();
    const ctrl = new PublicApiController(catalog, new InMemoryOrdersRepository());
    await runWithTenant(ctx(['products:read']), async () => {
      const page = await ctrl.listProducts(undefined, undefined, '1', '5');
      assert.ok(Array.isArray(page.data), 'data is an array');
      assert.equal(typeof page.total, 'number');
      assert.deepEqual(page.meta, { page: 1, page_size: 5, total: page.total });
      assert.ok(page.data.length <= 5);
    });
  });

  await check('pub/v1: missing scope is rejected 403 API_KEY_SCOPE_FORBIDDEN', async () => {
    const catalog = new InMemoryCatalogRepository();
    const ctrl = new PublicApiController(catalog, new InMemoryOrdersRepository());
    await runWithTenant(ctx(['orders:read']), async () => {
      await assert.rejects(
        () => ctrl.listProducts(undefined, undefined, '1', '20'),
        (e: HttpException) => e.getStatus() === 403 && (e.getResponse() as { code?: string }).code === 'API_KEY_SCOPE_FORBIDDEN'
      );
    });
  });

  await check('pub/v1: wildcard scope grants access', async () => {
    const catalog = new InMemoryCatalogRepository();
    const ctrl = new PublicApiController(catalog, new InMemoryOrdersRepository());
    await runWithTenant(ctx(['*']), async () => {
      const page = await ctrl.listProducts(undefined, undefined, '1', '20');
      assert.ok(Array.isArray(page.data));
    });
  });

  await check('pub/v1: product lookup 404s for unknown or non-active products', async () => {
    const catalog = new InMemoryCatalogRepository();
    const ctrl = new PublicApiController(catalog, new InMemoryOrdersRepository());
    await runWithTenant(ctx(['products:read']), async () => {
      await assert.rejects(() => ctrl.getProduct('00000000-0000-4000-8000-0000000000ff'), (e: HttpException) => e.getStatus() === 404);
    });
  });

  await check('pub/v1: orders redact the customer phone unless orders:pii is granted', async () => {
    const orders = new InMemoryOrdersRepository();
    await orders.addOrder({
      id: 'o-pub-1',
      tenantId: TENANT,
      number: 'ORD-PUB-1',
      source: 'storefront',
      status: 'delivered',
      customerSnapshot: { name: 'Ada', phone: '+923001234567', address: 'Lahore' },
      subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
      totalPaisa: 100000, paidPaisa: 100000, codFlag: true,
      payments: [], items: [],
      timeline: [{ status: 'delivered', at: new Date().toISOString(), by: 'staff-1' }],
      createdAt: new Date().toISOString()
    });
    const ctrl = new PublicApiController(new InMemoryCatalogRepository(), orders);
    await runWithTenant(ctx(['orders:read']), async () => {
      const list = await ctrl.listOrders(undefined, '1', '20');
      const row = list.data.find((o: { number: string }) => o.number === 'ORD-PUB-1');
      assert.ok(row, 'order present');
      assert.equal(row.customerSnapshot.name, 'Ada');
      assert.equal(row.customerSnapshot.phone, '*********4567', 'phone masked without orders:pii');
      assert.equal(row.timeline[0].by, undefined, 'timeline by-actor redacted');
    });
    await runWithTenant(ctx(['orders:read', 'orders:pii']), async () => {
      const list = await ctrl.listOrders(undefined, '1', '20');
      const row = list.data.find((o: { number: string }) => o.number === 'ORD-PUB-1') as
        | { customerSnapshot: { phone?: string; address?: string } }
        | undefined;
      assert.ok(row, 'order present in the pii view');
      assert.equal(row.customerSnapshot.phone, '+923001234567', 'phone unmasked with orders:pii');
      assert.equal(row.customerSnapshot.address, 'Lahore');
    });
  });
}
