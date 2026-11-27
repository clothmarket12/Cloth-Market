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

export interface CategoryRecord {
  id: string;
  tenantId: string;
  name: string;
  slug?: string;
  parentId?: string;
  sortOrder: number;
}

export interface ProductFilters {
  search?: string;
  category?: string;
  status?: string;
  page?: number;
  pageSize?: number;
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

export interface UpdateProductRecord {
  name?: string;
  description?: string;
  brand?: string;
  categoryId?: string;
  taxClass?: string;
  status?: 'draft' | 'active' | 'archived';
  images?: string[];
}

export interface UpdateVariantRecord {
  sku?: string;
  size?: string;
  color?: string;
  pricePaisa?: number;
  compareAtPaisa?: number;
  lowStockThreshold?: number;
  barcode?: string;
}

export interface VariantLookup {
  product: ProductRecord;
  variant: VariantRecord;
}

export interface StockMovementRecord {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  delta: number;
  reason: string;
  refType: string | null;
  refId: string | null;
  note: string | null;
  staffId: string | null;
  createdAt: string;
}

export interface StockMovementFilters {
  variant?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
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
  abstract updateProduct(tenantId: string, productId: string, input: UpdateProductRecord): Promise<ProductRecord | undefined>;
  abstract deleteProduct(tenantId: string, productId: string): Promise<boolean>;
  abstract updateVariant(
    tenantId: string,
    productId: string,
    variantId: string,
    input: UpdateVariantRecord
  ): Promise<VariantRecord | undefined>;
  abstract createVariant(tenantId: string, productId: string, input: VariantInputRecord): Promise<VariantRecord | undefined>;
  abstract listStockMovements(
    tenantId: string,
    filters: StockMovementFilters
  ): Promise<{ data: StockMovementRecord[]; total: number }>;
  abstract listCategories(tenantId: string): Promise<CategoryRecord[]>;
  abstract createCategory(tenantId: string, input: { name: string; parentId?: string; sortOrder?: number }): Promise<CategoryRecord>;
  abstract updateCategory(
    tenantId: string,
    categoryId: string,
    input: { name?: string; parentId?: string; sortOrder?: number }
  ): Promise<CategoryRecord | undefined>;
  abstract deleteCategory(tenantId: string, categoryId: string): Promise<boolean>;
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
