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

// PERF-004 (4.4): set-based checkout lookup — only the fields checkout
// validation and pricing need, so the batch SELECT stays narrow.
export interface CheckoutVariantLookup {
  product: Pick<ProductRecord, 'name' | 'status' | 'taxClass'>;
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

// DB-009 (6.31): business-document reference for a stock movement row.
// refType per the 001 column comment: 'order' | 'invoice' | 'adjustment'
// (manual admin adjustments use 'adjustment' with null refId; public returns
// use 'return_request').
export interface StockMovementRef {
  refType: string;
  refId?: string | null;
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
    allowNegative?: boolean,
    // DB-009 (6.31): business-document reference for the ledger row
    // ('order' | 'invoice' | 'adjustment' | 'return_request').
    ref?: StockMovementRef
  ): Promise<VariantRecord>;
  // PERF-004 (4.4): batch checkout lookups — one SELECT for the whole cart
  // instead of a per-line round trip inside the transaction.
  abstract findVariantsForCheckout(
    tenantId: string,
    variantIds: string[]
  ): Promise<Map<string, CheckoutVariantLookup>>;
  // SYS-PERF-001: batch barcode/SKU lookup for the single-call POS checkout.
  // One SELECT resolves every scanned/typed code to a variant; the result is
  // keyed by both the matched barcode code and the SKU (case preserved) so the
  // caller can resolve each cart line without a per-line round trip.
  abstract findVariantsByCodes(
    tenantId: string,
    codes: string[]
  ): Promise<Map<string, CheckoutVariantLookup>>;
  // PERF-004 (4.4): batch stock adjustments — one guarded UPDATE plus one
  // multi-row movements INSERT, atomically (all-or-nothing per call).
  abstract adjustStocks(
    tenantId: string,
    deltas: { variantId: string; delta: number; reason: string; note?: string; refType?: string; refId?: string | null }[],
    staffId: string
  ): Promise<void>;
  // AUD-C2-023: stock-adjust idempotency ('adjust:' namespace) reusing the
  // checkout_idempotency table — same claim/replay/complete/release
  // semantics as checkout keys, so a retried manual adjustment cannot
  // double-apply a delta.
  abstract tryClaimAdjust(tenantId: string, key: string, requestHash: string): Promise<boolean>;
  abstract getAdjustReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined>;
  abstract completeAdjust(tenantId: string, key: string, response: unknown, requestHash: string): Promise<void>;
  abstract releaseAdjust(tenantId: string, key: string): Promise<void>;
}
