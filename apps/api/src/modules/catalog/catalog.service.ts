import {
  BadRequestException,
  HttpException,
  Injectable,
  PayloadTooLargeException
} from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import {
  MAX_MEDIA_BYTES,
  MEDIA_MIME_EXTENSIONS,
  UPLOADS_ROOT
} from '../../common/media/media.config';
import { CatalogRepository } from './catalog.repository';
import { PresignedMediaUrlDto } from './dto/catalog.dto';

export interface PresignedMediaUrlResult {
  uploadUrl: string;
  publicUrl: string;
  storageKey: string;
  headers: Record<string, string>;
  expiresIn: number;
}

export interface LocalMediaUploadResult {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
}

// ARCH-011 (6.4): a checkout reservation line — variantId + qty (the quantity
// the order is deducting) and the SKU for the client-facing stock error.
export interface ReserveForCheckoutLine {
  variantId: string;
  qty: number;
  sku: string;
}

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// PR4-03 / P5-B05 / F-016: Service managing catalog media upload presigned URLs and assets
@Injectable()
export class CatalogService {
  constructor(private readonly catalog: CatalogRepository) {}

  // ARCH-011 (6.4): the checkout stock-reservation facade shared by POS and
  // storefront checkouts. One batch lookup (PERF-004), the stock + active
  // guards (same 409 codes/messages both checkouts used), then one guarded
  // batch UPDATE via the repository's adjustStocks writer (the stock guard at
  // typeorm-catalog.repository.ts — negative deltas can never drive stock
  // below zero). Runs inside the caller's ambient UnitOfWork transaction.
  async reserveForCheckout(
    tenantId: string,
    lines: ReserveForCheckoutLine[],
    orderId: string,
    by: string,
    note = 'checkout'
  ): Promise<void> {
    const lookups = await this.catalog.findVariantsForCheckout(
      tenantId,
      lines.map((l) => l.variantId)
    );
    for (const line of lines) {
      // Map keys are lowercased DB ids (typeorm-catalog.repository.ts), so
      // client-cased variantIds match after lowercasing (PERF-004 note in
      // storefront.service.ts priceLines).
      const lookup = lookups.get(line.variantId.toLowerCase());
      if (!lookup || lookup.variant.stock < line.qty) {
        throw new HttpException(
          { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock for ' + line.sku },
          409
        );
      }
      // F-22 / cs-13 (3.12): draft and archived products cannot be sold.
      if (lookup.product.status !== 'active') {
        throw new HttpException(
          { code: 'PRODUCT_UNAVAILABLE', message: lookup.product.name + ' is not available for purchase' },
          409
        );
      }
    }
    await this.catalog.adjustStocks(
      tenantId,
      lines.map((l) => ({
        variantId: l.variantId,
        delta: -l.qty,
        reason: 'sale',
        note,
        refType: 'order',
        refId: orderId
      })),
      by
    );
  }

  async generatePresignedMediaUrl(
    tenantId: string,
    dto: PresignedMediaUrlDto
  ): Promise<PresignedMediaUrlResult> {
    if (dto.sizeBytes !== undefined && (!Number.isFinite(dto.sizeBytes) || dto.sizeBytes <= 0 || dto.sizeBytes > MAX_MEDIA_BYTES)) {
      throw new BadRequestException('File size must be between 1 byte and 5MB');
    }

    const ext = this.resolveExtension(dto.filename, dto.contentType);
    const fileId = randomUUID();
    const storageKey = `tenants/${tenantId}/products/${fileId}.${ext}`;

    const isProd = process.env.NODE_ENV === 'production';
    const s3Configured = Boolean(
      process.env.S3_ENDPOINT &&
        process.env.S3_BUCKET &&
        process.env.S3_ACCESS_KEY &&
        process.env.S3_SECRET_KEY
    );
    if (isProd && !s3Configured) {
      throw new HttpException(
        { code: 'STORAGE_NOT_CONFIGURED', message: 'Object storage is not configured in production' },
        503
      );
    }

    const endpoint = process.env.S3_ENDPOINT || 'storage.clothmarket.pk';
    const bucket = process.env.S3_BUCKET || 'clothmarket-dev';
    const accessKey = process.env.S3_ACCESS_KEY || 'dev-access-key';
    // Cycle-1 hardening: never fall back to the JWT secret (or any other
    // credential class) for S3 signing. Production already refuses to boot
    // without full S3 config; dev keeps a dedicated dev-key fallback so the
    // presigned flow stays testable offline.
    const secretKey = process.env.S3_SECRET_KEY || 'dev-secret-key';
    const region = process.env.S3_REGION || 'ap-south-1';
    const expiresIn = 900; // 15 minutes
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const contentLength = dto.sizeBytes ?? MAX_MEDIA_BYTES;

    const isSecureEndpoint = endpoint.startsWith('https://') || !endpoint.includes('localhost');
    const protocol = isSecureEndpoint ? 'https://' : 'http://';
    const cleanEndpoint = endpoint.replace(/^https?:\/\//, '');

    // F-016: AWS SigV4 query-string signing binding host, content-type, and content-length.
    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const credential = `${accessKey}/${credentialScope}`;
    const signedHeaders = 'content-length;content-type;host';
    const queryParams = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': credential,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresIn),
      'X-Amz-SignedHeaders': signedHeaders
    });
    const canonicalHeaders =
      `content-length:${contentLength}\n` +
      `content-type:${dto.contentType}\n` +
      `host:${cleanEndpoint}\n`;
    const canonicalRequest = [
      'PUT',
      `/${bucket}/${storageKey}`,
      queryParams.toString(),
      canonicalHeaders,
      signedHeaders,
      'UNSIGNED-PAYLOAD'
    ].join('\n');
    // SEC-007: the canonical-request hash is a plain SHA-256 of the canonical
    // request — NOT an HMAC. Using createHmac('sha256', 'sigv4') here produced
    // a signature S3 can never reproduce, so every presigned upload 403'd.
    const canonicalRequestHash = createHash('sha256').update(canonicalRequest).digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalRequestHash].join('\n');
    const kDate = createHmac('sha256', 'AWS4' + secretKey).update(dateStamp).digest();
    const kRegion = createHmac('sha256', kDate).update(region).digest();
    const kService = createHmac('sha256', kRegion).update('s3').digest();
    const kSigning = createHmac('sha256', kService).update('aws4_request').digest();
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    // Only X-Amz-Signature is appended after the canonical request; any extra
    // unsigned query params would be folded into S3's reconstruction and
    // invalidate the signature.
    queryParams.set('X-Amz-Signature', signature);

    const uploadUrl = `${protocol}${cleanEndpoint}/${bucket}/${storageKey}?${queryParams.toString()}`;
    const publicUrl = `${protocol}${cleanEndpoint}/${bucket}/${storageKey}`;

    return {
      uploadUrl,
      publicUrl,
      storageKey,
      headers: {
        'Content-Type': dto.contentType,
        ...(dto.sizeBytes !== undefined ? { 'Content-Length': String(dto.sizeBytes) } : {})
      },
      expiresIn
    };
  }

  private resolveExtension(filename: string, contentType: string): string {
    const cleanName = filename.toLowerCase();
    if (cleanName.endsWith('.jpg') || cleanName.endsWith('.jpeg') || contentType === 'image/jpeg') return 'jpg';
    if (cleanName.endsWith('.png') || contentType === 'image/png') return 'png';
    if (cleanName.endsWith('.webp') || contentType === 'image/webp') return 'webp';
    throw new BadRequestException('Unsupported media file extension');
  }

  // P5-B05 / PR4-03: S3-free local upload path. Persists an in-memory upload
  // under <cwd>/uploads/tenants/<tenantId>/<uuid>.<ext> and returns its
  // storage key. The client filename is never trusted: the extension is
  // derived solely from the declared mimetype, and the tenant id must be a
  // valid UUID so the path can never escape the uploads root.
  async saveLocalMedia(
    tenantId: string,
    file?: { buffer?: Buffer; mimetype?: string; size?: number }
  ): Promise<LocalMediaUploadResult> {
    // DEV-017: local-disk media is a dev-only convenience. Outside
    // development/test this fails closed with 503 — mirroring the presigned
    // route's production guard — unless the operator explicitly opts back in
    // with LOCAL_MEDIA_UPLOAD_ENABLED=true (single-node deployments that
    // accept ephemeral, non-backed-up media).
    const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
    if (!isDevOrTest && process.env.LOCAL_MEDIA_UPLOAD_ENABLED !== 'true') {
      throw new HttpException(
        {
          code: 'LOCAL_MEDIA_DISABLED',
          message:
            'Local media upload is disabled outside development: use the presigned S3 flow or set LOCAL_MEDIA_UPLOAD_ENABLED=true'
        },
        503
      );
    }
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw new BadRequestException('Multipart file field "file" is required');
    }
    if (!TENANT_ID_RE.test(tenantId)) {
      throw new BadRequestException('Invalid tenant id');
    }
    const contentType = (file.mimetype ?? '').toLowerCase();
    const ext = MEDIA_MIME_EXTENSIONS[contentType];
    if (!ext) {
      throw new BadRequestException(
        'Unsupported media content type: only image/jpeg, image/png and image/webp are accepted'
      );
    }
    // Defense in depth: multer's fileSize limit already rejects >5MB with
    // 413, but never trust the parser alone.
    if (file.size !== undefined && file.size > MAX_MEDIA_BYTES) {
      throw new PayloadTooLargeException('File exceeds the 5MB limit');
    }
    const fileId = randomUUID();
    const storageKey = `tenants/${tenantId}/${fileId}.${ext}`;
    const filePath = resolve(UPLOADS_ROOT, storageKey);
    const root = resolve(UPLOADS_ROOT);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      throw new BadRequestException('Invalid storage key');
    }
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.buffer);
    return {
      storageKey,
      contentType,
      sizeBytes: file.size ?? file.buffer.length
    };
  }
}
