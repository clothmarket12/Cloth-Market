import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { PresignedMediaUrlDto } from './dto/catalog.dto';

export interface PresignedMediaUrlResult {
  uploadUrl: string;
  publicUrl: string;
  storageKey: string;
  headers: Record<string, string>;
  expiresIn: number;
}

const MAX_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB

// PR4-03 / P5-B05 / F-016: Service managing catalog media upload presigned URLs and assets
@Injectable()
export class CatalogService {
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
    const secretKey = process.env.S3_SECRET_KEY || process.env.JWT_SECRET || 'dev-secret-key';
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
    const canonicalRequestHash = createHmac('sha256', 'sigv4').update(canonicalRequest).digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalRequestHash].join('\n');
    const kDate = createHmac('sha256', 'AWS4' + secretKey).update(dateStamp).digest();
    const kRegion = createHmac('sha256', kDate).update(region).digest();
    const kService = createHmac('sha256', kRegion).update('s3').digest();
    const kSigning = createHmac('sha256', kService).update('aws4_request').digest();
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    queryParams.set('X-Amz-Signature', signature);
    queryParams.set('signature', signature);
    queryParams.set('expires', String(Math.floor(now.getTime() / 1000) + expiresIn));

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
}
