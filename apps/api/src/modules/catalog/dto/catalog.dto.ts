import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested
} from 'class-validator';

// SYS5-WEB-001: product image URLs are restricted to the SAME origins the
// storefront CSP img-src permits (apps/web-storefront/lib/security-headers.ts
// derives img-src from OPTIMIZABLE_IMAGE_ORIGINS in lib/image-host.ts):
//   - the S3/CDN host (S3_ENDPOINT, default storage.clothmarket.pk),
//   - localhost (dev media / MinIO / the API's own origin in local runs), and
//   - the PUBLIC_MEDIA_BASE_URL host (the API's media origin when configured).
// The storefront's 'self' source maps to the API's own request host, which is
// PUBLIC_MEDIA_BASE_URL (or localhost in dev) — in production S3 is mandatory,
// so the env-derived list below covers every deployed origin. The list is
// intentionally small; any other host is rejected with a clear message below.
function imageHostAllowlistRegex(): RegExp {
  const hosts: string[] = [];
  const rawS3 = (process.env.S3_ENDPOINT || 'storage.clothmarket.pk').replace(/^https?:\/\//, '');
  const s3Host = rawS3.split(':')[0];
  if (s3Host) hosts.push(s3Host);
  hosts.push('localhost');
  const mediaBase = process.env.PUBLIC_MEDIA_BASE_URL;
  if (mediaBase) {
    try {
      const host = new URL(mediaBase).hostname;
      if (host) hosts.push(host);
    } catch {
      // invalid configuration: skip — the URL is not a parseable origin
    }
  }
  const escaped = [...new Set(hosts)].map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^https?://(?:${escaped.join('|')})(?::\\d{1,5})?(?:/|$)`, 'i');
}

export const IMAGE_HOST_ALLOWLIST_RE = imageHostAllowlistRegex();
export const IMAGE_HOST_ALLOWLIST_MESSAGE =
  'Image URL host is not allowed — product images must come from the configured media host (S3/CDN, PUBLIC_MEDIA_BASE_URL) or localhost';

export class VariantInputDto {
  @IsString()
  @IsNotEmpty()
  sku!: string;

  @IsOptional()
  @IsString()
  size?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsInt()
  @Min(0)
  pricePaisa!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  compareAtPaisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  stock?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockThreshold?: number;

  @IsOptional()
  @IsString()
  // APIDB-018: barcodes.code is varchar(64); without this a >64-char barcode
  // raises 22001 which the problem filter does not map (500 instead of 400).
  @MaxLength(64)
  barcode?: string;
}

export class CreateProductDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  brand?: string;

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @IsString()
  taxClass?: string;

  @IsOptional()
  @IsIn(['draft', 'active', 'archived'])
  status?: string;

  // P5-B05 / PR4-03: Hardened media URL, extension, array length, and string length validation
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10, { message: 'Maximum 10 images allowed per product' })
  @IsString({ each: true })
  @MaxLength(500, { each: true, message: 'Image URL must not exceed 500 characters' })
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { each: true, message: 'Each image must be a valid HTTP or HTTPS URL' }
  )
  @Matches(/\.(jpe?g|png|webp)(\?.*)?$/i, {
    each: true,
    message: 'Images must have a .jpg, .jpeg, .png, or .webp file extension'
  })
  // SYS5-WEB-001: validation parity with the storefront CSP img-src — hosts
  // outside the media allowlist are rejected with a clear error.
  @Matches(IMAGE_HOST_ALLOWLIST_RE, { each: true, message: IMAGE_HOST_ALLOWLIST_MESSAGE })
  images?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];
}

export class UpdateProductDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  brand?: string;

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @IsString()
  taxClass?: string;

  @IsOptional()
  @IsIn(['draft', 'active', 'archived'])
  status?: 'draft' | 'active' | 'archived';

  // P5-B05 / PR4-03: Hardened media URL, extension, array length, and string length validation
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10, { message: 'Maximum 10 images allowed per product' })
  @IsString({ each: true })
  @MaxLength(500, { each: true, message: 'Image URL must not exceed 500 characters' })
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { each: true, message: 'Each image must be a valid HTTP or HTTPS URL' }
  )
  @Matches(/\.(jpe?g|png|webp)(\?.*)?$/i, {
    each: true,
    message: 'Images must have a .jpg, .jpeg, .png, or .webp file extension'
  })
  // SYS5-WEB-001: validation parity with the storefront CSP img-src — hosts
  // outside the media allowlist are rejected with a clear error.
  @Matches(IMAGE_HOST_ALLOWLIST_RE, { each: true, message: IMAGE_HOST_ALLOWLIST_MESSAGE })
  images?: string[];
}

export class UpdateVariantDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  sku?: string;

  @IsOptional()
  @IsString()
  size?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  pricePaisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  compareAtPaisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockThreshold?: number;

  @IsOptional()
  @IsString()
  barcode?: string;
}

export class CategoryDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  parent_id?: string;

  @IsOptional()
  @IsInt()
  sort_order?: number;
}

export class UpdateCategoryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  parent_id?: string;

  @IsOptional()
  @IsInt()
  sort_order?: number;
}

export class AdjustStockDto {
  @IsInt()
  delta!: number;

  @IsIn(['received', 'damaged', 'count_adjustment', 'sale', 'return'])
  reason!: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsBoolean()
  allow_negative?: boolean;
}

// PR4-03 / P5-B05: Media presigned URL request DTO
export class PresignedMediaUrlDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename!: string;

  @IsString()
  @IsIn(['image/jpeg', 'image/png', 'image/webp'], {
    message: 'contentType must be one of: image/jpeg, image/png, image/webp'
  })
  contentType!: 'image/jpeg' | 'image/png' | 'image/webp';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5 * 1024 * 1024, { message: 'File size must not exceed 5MB' })
  sizeBytes?: number;
}

// APIDB-004: GET /products binds a whitelisted query DTO so undocumented
// params are rejected under FORBID_NON_WHITELISTED instead of silently
// returning unfiltered data.
export class CatalogListQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsIn(['draft', 'active', 'archived'])
  status?: string;

  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  page_size?: string;
}

