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
  slug?: string;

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
  slug?: string;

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

