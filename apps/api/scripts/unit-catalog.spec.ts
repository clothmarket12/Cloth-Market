// qa-08 (6.10): per-module unit specs for CatalogService — presigned media
// URL signing (F-016 / SEC-007) and the local upload path (P5-B05 / DEV-017).
// Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { BadRequestException, HttpException, PayloadTooLargeException } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CatalogService } from '../src/modules/catalog/catalog.service';
import { NoopUnitOfWork, UnitOfWork } from '../src/database/unit-of-work';
import { CatalogController } from '../src/modules/catalog/catalog.controller';
import { CatalogRepository } from '../src/modules/catalog/catalog.repository';
import { InMemoryCatalogRepository } from '../src/modules/catalog/in-memory-catalog.repository';
import { runWithTenant } from '../src/common/tenant/tenant-context';
import { PresignedMediaUrlDto } from '../src/modules/catalog/dto/catalog.dto';
import { UPLOADS_ROOT } from '../src/common/media/media.config';
import { UnitCheck } from './lib/check';

const TENANT = 'dddd1111-2222-4333-8444-555566667777';

function withEnv(patch: Record<string, string | undefined>, fn: () => void | Promise<void>): Promise<void> | void {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(patch)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const r = fn();
    if (r instanceof Promise) return r.finally(restore);
    restore();
  } catch (err) {
    restore();
    throw err;
  }
}

export async function runCatalogSpecs(check: UnitCheck): Promise<void> {
  await check('CatalogService.generatePresignedMediaUrl rejects oversized and non-image uploads', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    await assert.rejects(
      () => svc.generatePresignedMediaUrl(TENANT, { filename: 'a.jpg', contentType: 'image/jpeg', sizeBytes: 5 * 1024 * 1024 + 1 }),
      BadRequestException
    );
    await assert.rejects(
      () => svc.generatePresignedMediaUrl(TENANT, { filename: 'a.exe', contentType: 'application/octet-stream' } as unknown as PresignedMediaUrlDto),
      BadRequestException
    );
  });

  await check('CatalogService.generatePresignedMediaUrl produces a SigV4-signed PUT URL (F-016)', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    const res = await svc.generatePresignedMediaUrl(TENANT, { filename: 'photo.JPG', contentType: 'image/jpeg', sizeBytes: 1234 });
    assert.ok(res.storageKey.startsWith('tenants/' + TENANT + '/products/'), res.storageKey);
    assert.ok(res.storageKey.endsWith('.jpg'), 'extension derived from the filename');
    const u = new URL(res.uploadUrl);
    assert.equal(u.pathname.split('/').pop(), res.storageKey.split('/').pop());
    assert.ok(u.searchParams.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256');
    assert.ok(/^[0-9a-f]{64}$/.test(u.searchParams.get('X-Amz-Signature') ?? ''), 'hex signature');
    assert.ok((u.searchParams.get('X-Amz-Credential') ?? '').includes('dev-access-key'));
    assert.equal(res.headers['Content-Type'], 'image/jpeg');
    assert.equal(res.headers['Content-Length'], '1234');
    assert.equal(res.expiresIn, 900);
    assert.equal(res.publicUrl, res.uploadUrl.split('?')[0]);
  });

  await check('CatalogService.generatePresignedMediaUrl fails closed without S3 config in production', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    await withEnv(
      { NODE_ENV: 'production', S3_ENDPOINT: undefined, S3_BUCKET: undefined, S3_ACCESS_KEY: undefined, S3_SECRET_KEY: undefined },
      async () => {
        await assert.rejects(
          () => svc.generatePresignedMediaUrl(TENANT, { filename: 'a.jpg', contentType: 'image/jpeg' }),
          (e: { getStatus?: () => number; code?: string }) => e.getStatus?.() === 503
        );
      }
    );
  });

  await check('CatalogService.saveLocalMedia fails closed outside development/test (DEV-017)', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    await withEnv({ NODE_ENV: 'production', LOCAL_MEDIA_UPLOAD_ENABLED: undefined }, async () => {
      await assert.rejects(
        () => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 1 }),
        (e: { getStatus?: () => number }) => e.getStatus?.() === 503
      );
    });
  });

  await check('CatalogService.saveLocalMedia rejects missing file, bad tenant and unsupported types', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    await assert.rejects(() => svc.saveLocalMedia(TENANT, undefined), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia(TENANT, { buffer: Buffer.alloc(0), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia('not-a-uuid', { buffer: Buffer.from('x'), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/gif' }), BadRequestException);
  });

  await check('CatalogService.saveLocalMedia rejects >5MB files even when the parser is bypassed', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    await assert.rejects(
      () => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 5 * 1024 * 1024 + 1 }),
      PayloadTooLargeException
    );
  });

  await check('CatalogService.saveLocalMedia writes the buffer under the uploads root and returns its key', async () => {
    const svc = new CatalogService({} as CatalogRepository);
    const res = await svc.saveLocalMedia(TENANT, { buffer: Buffer.from('PNGDATA'), mimetype: 'image/png', size: 7 });
    assert.equal(res.contentType, 'image/png');
    assert.equal(res.sizeBytes, 7);
    assert.ok(res.storageKey.startsWith('tenants/' + TENANT + '/'));
    const filePath = resolve(UPLOADS_ROOT, res.storageKey);
    const root = resolve(UPLOADS_ROOT);
    assert.ok(filePath.startsWith(root), 'path stays under the uploads root');
    assert.equal(require('node:fs').readFileSync(filePath, 'utf8'), 'PNGDATA');
    await unlink(filePath); // hygiene: this is a unit-test artifact
  });

  // ---- ARCH-011 (6.4): reserveForCheckout facade over the in-memory seam ----

  await check('CatalogService.reserveForCheckout deducts stock through one batch adjustment (ARCH-011)', async () => {
    const repo = new InMemoryCatalogRepository();
    const svc = new CatalogService(repo);
    const product = await repo.createProduct(TENANT, {
      name: 'Kurta',
      taxClass: 'std',
      status: 'active',
      variants: [{ sku: 'RES-1', pricePaisa: 100000, stock: 5, lowStockThreshold: 1 }]
    });
    const variantId = product.variants[0].id;
    await svc.reserveForCheckout(
      TENANT,
      [{ variantId, qty: 3, sku: 'RES-1' }],
      '00000000-0000-4000-8000-00000000c2e1',
      'staff-1',
      'pos checkout'
    );
    const after = await repo.findVariant(TENANT, variantId);
    assert.equal(after?.variant.stock, 2, '3 of 5 deducted');
    const movements = await repo.listStockMovements(TENANT, {});
    assert.equal(movements.data.length, 1);
    assert.equal(movements.data[0].delta, -3);
    assert.equal(movements.data[0].reason, 'sale');
  });

  await check('CatalogService.reserveForCheckout guards stock and product status with 409s (ARCH-011)', async () => {
    const repo = new InMemoryCatalogRepository();
    const svc = new CatalogService(repo);
    const active = await repo.createProduct(TENANT, {
      name: 'Active',
      taxClass: 'std',
      status: 'active',
      variants: [{ sku: 'RES-2', pricePaisa: 50000, stock: 1, lowStockThreshold: 0 }]
    });
    const draft = await repo.createProduct(TENANT, {
      name: 'Draft',
      taxClass: 'std',
      status: 'draft',
      variants: [{ sku: 'RES-3', pricePaisa: 50000, stock: 10, lowStockThreshold: 0 }]
    });
    const activeId = active.variants[0].id;
    const draftId = draft.variants[0].id;
    // Insufficient stock -> 409 STOCK_INSUFFICIENT, no deduction.
    await assert.rejects(
      () => svc.reserveForCheckout(TENANT, [{ variantId: activeId, qty: 2, sku: 'RES-2' }], '00000000-0000-4000-8000-00000000c2e1', 'staff-1'),
      (e: unknown) =>
        e instanceof HttpException &&
        e.getStatus() === 409 &&
        (e.getResponse() as { code?: string }).code === 'STOCK_INSUFFICIENT'
    );
    assert.equal((await repo.findVariant(TENANT, activeId))?.variant.stock, 1, 'nothing deducted');
    // Unknown variant -> 409 STOCK_INSUFFICIENT (same guard as PosService.checkout).
    await assert.rejects(
      () => svc.reserveForCheckout(TENANT, [{ variantId: '00000000-0000-4000-8000-00000000ffff', qty: 1, sku: 'NOPE' }], '00000000-0000-4000-8000-00000000c2e1', 'staff-1'),
      (e: unknown) => e instanceof HttpException && e.getStatus() === 409
    );
    // Draft product -> 409 PRODUCT_UNAVAILABLE.
    await assert.rejects(
      () => svc.reserveForCheckout(TENANT, [{ variantId: draftId, qty: 1, sku: 'RES-3' }], '00000000-0000-4000-8000-00000000c2e1', 'staff-1'),
      (e: unknown) =>
        e instanceof HttpException &&
        e.getStatus() === 409 &&
        (e.getResponse() as { code?: string }).code === 'PRODUCT_UNAVAILABLE'
    );
  });

  await check('AUD-C2-023: adjust claims replay once, reject hash reuse, and release only in-flight claims', async () => {
    const repo = new InMemoryCatalogRepository();
    const key = 'adjust:test-key-1';
    const hashA = 'hash-a';
    const hashB = 'hash-b';
    assert.equal(await repo.tryClaimAdjust(TENANT, key, hashA), true, 'first claim wins');
    assert.equal(await repo.tryClaimAdjust(TENANT, key, hashA), false, 'same hash re-claim is a no-op');
    await assert.rejects(
      () => repo.tryClaimAdjust(TENANT, key, hashB),
      (e: unknown) => e instanceof Error && e.message === 'IDEMPOTENCY_KEY_REUSED'
    );
    assert.equal(await repo.getAdjustReplay(TENANT, key, hashA), undefined, 'no replay while in-flight');
    await repo.completeAdjust(TENANT, key, { variant_id: 'v1', stock: 4 }, hashA);
    assert.deepEqual(await repo.getAdjustReplay(TENANT, key, hashA), { variant_id: 'v1', stock: 4 }, 'replay after completion');
    await repo.releaseAdjust(TENANT, key);
    assert.deepEqual(await repo.getAdjustReplay(TENANT, key, hashA), { variant_id: 'v1', stock: 4 }, 'completed claim survives release');

    const key2 = 'adjust:test-key-2';
    await repo.tryClaimAdjust(TENANT, key2, hashA);
    await repo.releaseAdjust(TENANT, key2);
    assert.equal(await repo.getAdjustReplay(TENANT, key2, hashA), undefined, 'in-flight claim released');
    assert.equal(await repo.tryClaimAdjust(TENANT, key2, hashA), true, 'released key can be claimed again');
  });

  await check('AUD-C2-023: the adjust endpoint replays the stored result for a repeated key instead of double-applying', async () => {
    const repo = new InMemoryCatalogRepository();
    const products = await repo.listProducts(TENANT, { status: 'active', page: 1, pageSize: 10 });
    const product = products.data[0];
    const variant = product.variants[0];
    const before = variant.stock;
    const ctrl = new CatalogController(
      repo,
      { record: () => undefined } as never,
      { checkElevationAsync: async () => true } as never,
      undefined
    );
    const dto = { delta: 3, reason: 'restock' };
    const first = (await runWithTenant({ tenantId: TENANT, userId: 'staff-1', role: 'owner', scoped: false, scopes: [] }, () =>
      ctrl.adjust(product.id, variant.id, dto as never, undefined, 'adjust-ctrl-key-1')
    )) as { variant_id: string; stock: number };
    const second = (await runWithTenant({ tenantId: TENANT, userId: 'staff-1', role: 'owner', scoped: false, scopes: [] }, () =>
      ctrl.adjust(product.id, variant.id, dto as never, undefined, 'adjust-ctrl-key-1')
    )) as { variant_id: string; stock: number };
    assert.deepEqual(second, first, 'replay returns the byte-identical stored result');
    assert.equal(first.stock, before + 3, 'delta applied exactly once');
    // Same key, DIFFERENT payload -> 409 IDEMPOTENCY_KEY_REUSED (C1-012 lesson).
    await assert.rejects(
      () =>
        runWithTenant({ tenantId: TENANT, userId: 'staff-1', role: 'owner', scoped: false, scopes: [] }, () =>
          ctrl.adjust(product.id, variant.id, { delta: 5, reason: 'restock' } as never, undefined, 'adjust-ctrl-key-1')
        ) as Promise<unknown>,
      (e: unknown) =>
        e instanceof HttpException &&
        e.getStatus() === 409 &&
        (e.getResponse() as { code?: string }).code === 'IDEMPOTENCY_KEY_REUSED'
    );
  });

  await check('AUD-C3-010: a claim is NOT released once the mutation committed (completeAdjust failure cannot double-apply)', async () => {
    const repo = new InMemoryCatalogRepository();
    const products = await repo.listProducts(TENANT, { status: 'active', page: 1, pageSize: 10 });
    const product = products.data[0];
    const variant = product.variants[0];
    const before = variant.stock;
    let released = 0;
    const realRelease = repo.releaseAdjust.bind(repo);
    repo.releaseAdjust = async (tenantId: string, key: string) => {
      released += 1;
      return realRelease(tenantId, key);
    };
    // Simulate a transient failure AFTER adjustStock committed.
    repo.completeAdjust = async () => {
      throw new Error('transient complete failure');
    };
    const ctrl = new CatalogController(
      repo,
      { record: () => undefined } as never,
      { checkElevationAsync: async () => true } as never,
      undefined,
      new NoopUnitOfWork() as unknown as UnitOfWork
    );
    await assert.rejects(
      () =>
        runWithTenant({ tenantId: TENANT, userId: 'staff-1', role: 'owner', scoped: false, scopes: [] }, () =>
          ctrl.adjust(product.id, variant.id, { delta: 3, reason: 'restock' } as never, undefined, 'adjust-atomic-key')
        ) as Promise<unknown>,
      /transient complete failure/
    );
    assert.equal(await repo.findVariant(TENANT, variant.id).then((f) => f?.variant.stock), before + 3, 'delta applied once');
    assert.equal(released, 0, 'a committed claim must not be released (retry would double-apply)');
  });

  await check('AUD-C4-013: IDEMPOTENCY_KEY_REUSED raised by the in-atomic claim maps to 409 (not 500)', async () => {
    const repo = new InMemoryCatalogRepository();
    const products = await repo.listProducts(TENANT, { status: 'active', page: 1, pageSize: 10 });
    const product = products.data[0];
    const variant = product.variants[0];
    // Simulate losing the TOCTOU race: the pre-check sees no replay, but the
    // claim INSIDE runAtomic discovers the key was concurrently taken with a
    // different payload and throws the raw marker.
    repo.tryClaimAdjust = async () => {
      throw new Error('IDEMPOTENCY_KEY_REUSED');
    };
    const ctrl = new CatalogController(
      repo,
      { record: () => undefined } as never,
      { checkElevationAsync: async () => true } as never,
      undefined,
      new NoopUnitOfWork() as unknown as UnitOfWork
    );
    await assert.rejects(
      () =>
        runWithTenant({ tenantId: TENANT, userId: 'staff-1', role: 'owner', scoped: false, scopes: [] }, () =>
          ctrl.adjust(product.id, variant.id, { delta: 1, reason: 'restock' } as never, undefined, 'race-key')
        ) as Promise<unknown>,
      (e: unknown) =>
        e instanceof HttpException &&
        e.getStatus() === 409 &&
        (e.getResponse() as { code?: string }).code === 'IDEMPOTENCY_KEY_REUSED'
    );
  });

  await check('AUD-C4-015: adjust claims prune stale incomplete at 24h and completed only past 30 days', async () => {
    const repo = new InMemoryCatalogRepository();
    const claims = (
      repo as unknown as {
        adjustClaimsByTenant: Map<string, Map<string, { hash: string; createdAt: number; completedAt?: number }>>;
      }
    ).adjustClaimsByTenant;
    const DAY = 24 * 60 * 60 * 1000;

    const staleIncomplete = 'adjust:stale-incomplete';
    await repo.tryClaimAdjust(TENANT, staleIncomplete, 'h');
    const map = claims.get(TENANT)!;
    map.get(staleIncomplete)!.createdAt = Date.now() - 25 * 60 * 60 * 1000;

    const freshCompleted = 'adjust:fresh-completed';
    await repo.tryClaimAdjust(TENANT, freshCompleted, 'h');
    await repo.completeAdjust(TENANT, freshCompleted, { stock: 1 }, 'h');

    const staleCompleted = 'adjust:stale-completed';
    await repo.tryClaimAdjust(TENANT, staleCompleted, 'h');
    await repo.completeAdjust(TENANT, staleCompleted, { stock: 2 }, 'h');
    map.get(staleCompleted)!.createdAt = Date.now() - 31 * DAY;

    // Any new claim triggers the namespace's own prune (no checkout traffic needed).
    assert.equal(await repo.tryClaimAdjust(TENANT, 'adjust:trigger', 'h'), true);
    assert.equal(await repo.getAdjustReplay(TENANT, staleIncomplete, 'h'), undefined, 'stale incomplete claim pruned');
    assert.deepEqual(await repo.getAdjustReplay(TENANT, freshCompleted, 'h'), { stock: 1 }, 'completed claim still replays');
    assert.equal(await repo.getAdjustReplay(TENANT, staleCompleted, 'h'), undefined, 'completed claim past 30d pruned');
  });
}
