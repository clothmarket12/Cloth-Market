// qa-08 (6.10): per-module unit specs for CatalogService — presigned media
// URL signing (F-016 / SEC-007) and the local upload path (P5-B05 / DEV-017).
// Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CatalogService } from '../src/modules/catalog/catalog.service';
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
    const svc = new CatalogService();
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
    const svc = new CatalogService();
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
    const svc = new CatalogService();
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
    const svc = new CatalogService();
    await withEnv({ NODE_ENV: 'production', LOCAL_MEDIA_UPLOAD_ENABLED: undefined }, async () => {
      await assert.rejects(
        () => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 1 }),
        (e: { getStatus?: () => number }) => e.getStatus?.() === 503
      );
    });
  });

  await check('CatalogService.saveLocalMedia rejects missing file, bad tenant and unsupported types', async () => {
    const svc = new CatalogService();
    await assert.rejects(() => svc.saveLocalMedia(TENANT, undefined), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia(TENANT, { buffer: Buffer.alloc(0), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia('not-a-uuid', { buffer: Buffer.from('x'), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/gif' }), BadRequestException);
  });

  await check('CatalogService.saveLocalMedia rejects >5MB files even when the parser is bypassed', async () => {
    const svc = new CatalogService();
    await assert.rejects(
      () => svc.saveLocalMedia(TENANT, { buffer: Buffer.from('x'), mimetype: 'image/png', size: 5 * 1024 * 1024 + 1 }),
      PayloadTooLargeException
    );
  });

  await check('CatalogService.saveLocalMedia writes the buffer under the uploads root and returns its key', async () => {
    const svc = new CatalogService();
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
}
