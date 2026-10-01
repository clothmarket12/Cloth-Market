// Repository seam for the catalog module: the TypeORM implementation is backed
// by migration 001_initial_schema.sql; the in-memory one serves as a fallback
// when DATABASE_URL is not configured.
export interface VariantRecord {
  id: string;
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  compareAtPaisa?: number;
  stock: number;
  lowStockThreshold: number;
  barcode?: string;
}

export interface ProductRecord {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  brand?: string;
  categoryId?: string;
  taxClass: string;
  status: 'draft' | 'active' | 'archived';
  images: string[];
  variants: VariantRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductFilters {
  search?: string;
  category?: string;
  status?: string;
}

export interface VariantInputRecord {
  sku: string;
  size?: string;
  color?: string;
  pricePaisa: number;
  compareAtPaisa?: number;
  stock?: number;
  lowStockThreshold?: number;
  barcode?: string;
}

export interface CreateProductRecord {
  name: string;
  description?: string;
  brand?: string;
  categoryId?: string;
  taxClass?: string;
  status?: string;
  images?: string[];
  variants?: VariantInputRecord[];
}

export interface VariantLookup {
  product: ProductRecord;
  variant: VariantRecord;
}

export interface LowStockRecord {
  sku: string;
  stock: number;
  threshold: number;
  productName: string;
}

export abstract class CatalogRepository {
  abstract listProducts(tenantId: string, filters: ProductFilters): Promise<{ data: ProductRecord[]; total: number }>;
  abstract findProduct(tenantId: string, productId: string): Promise<ProductRecord | undefined>;
  abstract findVariant(tenantId: string, variantId: string): Promise<VariantLookup | undefined>;
  abstract findVariantByCode(tenantId: string, code: string): Promise<VariantLookup | undefined>;
  abstract findVariantBySku(tenantId: string, sku: string): Promise<VariantLookup | undefined>;
  abstract createProduct(tenantId: string, input: CreateProductRecord): Promise<ProductRecord>;
  abstract countLowStock(tenantId: string): Promise<number>;
  abstract listLowStock(tenantId: string, limit?: number): Promise<LowStockRecord[]>;
  abstract adjustStock(
    tenantId: string,
    variantId: string,
    delta: number,
    reason: string,
    note: string | undefined,
    staffId: string,
    allowNegative?: boolean
  ): Promise<VariantRecord>;
}
