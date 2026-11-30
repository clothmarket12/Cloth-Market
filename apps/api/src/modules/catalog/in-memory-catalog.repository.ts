import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CatalogRepository,
  CategoryRecord,
  CheckoutVariantLookup,
  CreateProductRecord,
  LowStockRecord,
  ProductFilters,
  ProductRecord,
  StockMovementFilters,
  StockMovementRecord,
  StockMovementRef,
  UpdateProductRecord,
  UpdateVariantRecord,
  VariantInputRecord,
  VariantRecord
} from './catalog.repository';

function seedProducts(tenantId: string): ProductRecord[] {
  return [
    {
      id: randomUUID(),
      tenantId,
      name: 'Embroidered Kameez',
      description: 'Premium embroidered lawn kameez.',
      brand: 'Kashmir',
      taxClass: 'textile',
      status: 'active',
      images: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      variants: [
        { id: randomUUID(), sku: 'KAM-M-RED', size: 'M', color: 'Red', pricePaisa: 250000, stock: 12, lowStockThreshold: 3, barcode: 'KAM-M-RED' },
        { id: randomUUID(), sku: 'KAM-L-RED', size: 'L', color: 'Red', pricePaisa: 250000, stock: 5, lowStockThreshold: 3, barcode: 'KAM-L-RED' },
        { id: randomUUID(), sku: 'KAM-M-BLUE', size: 'M', color: 'Blue', pricePaisa: 260000, stock: 0, lowStockThreshold: 3, barcode: 'KAM-M-BLUE' }
      ]
    },
    {
      id: randomUUID(),
      tenantId,
      name: 'Cotton Shalwar',
      description: 'Comfortable everyday cotton shalwar.',
      taxClass: 'textile',
      status: 'active',
      images: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      variants: [
        { id: randomUUID(), sku: 'SHL-M-WHT', size: 'M', color: 'White', pricePaisa: 120000, stock: 20, lowStockThreshold: 5, barcode: '8964001234567' }
      ]
    }
  ];
}

@Injectable()
export class InMemoryCatalogRepository extends CatalogRepository {
  private readonly productsByTenant = new Map<string, ProductRecord[]>();
  private readonly categoriesByTenant = new Map<string, CategoryRecord[]>();
  private readonly movementsByTenant = new Map<string, StockMovementRecord[]>();

  private products(tenantId: string): ProductRecord[] {
    let list = this.productsByTenant.get(tenantId);
    if (!list) {
      list = seedProducts(tenantId);
      this.productsByTenant.set(tenantId, list);
    }
    return list;
  }

  async listProducts(tenantId: string, filters: ProductFilters): Promise<{ data: ProductRecord[]; total: number }> {
    let data = this.products(tenantId);
    if (filters.status) data = data.filter((p) => p.status === filters.status);
    if (filters.category) data = data.filter((p) => p.categoryId === filters.category);
    if (filters.search) {
      const q = filters.search.toLowerCase();
      data = data.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.variants.some((v) => v.sku.toLowerCase().includes(q) || (v.barcode ?? '').toLowerCase().includes(q))
      );
    }
    const total = data.length;
    if (filters.page && filters.pageSize) {
      const size = Math.min(filters.pageSize, 100);
      const page = Math.max(filters.page, 1);
      data = data.slice((page - 1) * size, page * size);
    }
    return { data, total };
  }

  async findProduct(tenantId: string, productId: string): Promise<ProductRecord | undefined> {
    return this.products(tenantId).find((p) => p.id === productId);
  }

  async findVariant(tenantId: string, variantId: string) {
    for (const product of this.products(tenantId)) {
      const variant = product.variants.find((v) => v.id === variantId);
      if (variant) return { product, variant };
    }
    return undefined;
  }

  async findVariantByCode(tenantId: string, code: string) {
    for (const product of this.products(tenantId)) {
      const variant = product.variants.find((v) => v.barcode === code || v.sku === code);
      if (variant) return { product, variant };
    }
    return undefined;
  }

  async findVariantBySku(tenantId: string, sku: string) {
    for (const product of this.products(tenantId)) {
      const variant = product.variants.find((v) => v.sku === sku);
      if (variant) return { product, variant };
    }
    return undefined;
  }

  async createProduct(tenantId: string, input: CreateProductRecord): Promise<ProductRecord> {
    const now = new Date().toISOString();
    const variants: VariantRecord[] = (input.variants ?? []).map((v) => ({
      id: randomUUID(),
      sku: v.sku,
      size: v.size,
      color: v.color,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa,
      stock: v.stock ?? 0,
      lowStockThreshold: v.lowStockThreshold ?? 0,
      barcode: v.barcode ?? v.sku
    }));
    const product: ProductRecord = {
      id: randomUUID(),
      tenantId,
      name: input.name,
      description: input.description ?? '',
      brand: input.brand,
      categoryId: input.categoryId,
      taxClass: input.taxClass ?? 'std',
      status: (input.status as ProductRecord['status']) ?? 'draft',
      images: input.images ?? [],
      variants,
      createdAt: now,
      updatedAt: now
    };
    this.products(tenantId).push(product);
    return product;
  }

  async updateProduct(tenantId: string, productId: string, input: UpdateProductRecord): Promise<ProductRecord | undefined> {
    const p = await this.findProduct(tenantId, productId);
    if (!p) return undefined;
    if (input.name !== undefined) p.name = input.name;
    if (input.description !== undefined) p.description = input.description;
    if (input.brand !== undefined) p.brand = input.brand;
    if (input.categoryId !== undefined) p.categoryId = input.categoryId;
    if (input.taxClass !== undefined) p.taxClass = input.taxClass;
    if (input.status !== undefined) p.status = input.status;
    if (input.images !== undefined) p.images = input.images;
    p.updatedAt = new Date().toISOString();
    return p;
  }

  async deleteProduct(tenantId: string, productId: string): Promise<boolean> {
    const updated = await this.updateProduct(tenantId, productId, { status: 'archived' });
    return !!updated;
  }

  async updateVariant(
    tenantId: string,
    productId: string,
    variantId: string,
    input: UpdateVariantRecord
  ): Promise<VariantRecord | undefined> {
    const p = await this.findProduct(tenantId, productId);
    const v = p?.variants.find((item) => item.id === variantId);
    if (!v) return undefined;
    if (input.sku !== undefined) v.sku = input.sku;
    if (input.size !== undefined) v.size = input.size;
    if (input.color !== undefined) v.color = input.color;
    if (input.pricePaisa !== undefined) v.pricePaisa = input.pricePaisa;
    if (input.compareAtPaisa !== undefined) v.compareAtPaisa = input.compareAtPaisa;
    if (input.lowStockThreshold !== undefined) v.lowStockThreshold = input.lowStockThreshold;
    if (input.barcode !== undefined) v.barcode = input.barcode;
    return v;
  }

  // APIDB-018 (Phase 2 item 2.13): add a variant row to an existing product.
  async createVariant(tenantId: string, productId: string, input: VariantInputRecord): Promise<VariantRecord | undefined> {
    const product = this.products(tenantId).find((p) => p.id === productId);
    if (!product) return undefined;
    const variant: VariantRecord = {
      id: randomUUID(),
      sku: input.sku,
      size: input.size,
      color: input.color,
      pricePaisa: input.pricePaisa,
      compareAtPaisa: input.compareAtPaisa,
      stock: input.stock ?? 0,
      lowStockThreshold: input.lowStockThreshold ?? 0,
      barcode: input.barcode ?? input.sku
    };
    product.variants.push(variant);
    product.updatedAt = new Date().toISOString();
    return variant;
  }

  // APIDB-018 (Phase 2 item 2.13): append-only ledger read, newest first.
  async listStockMovements(
    tenantId: string,
    filters: StockMovementFilters
  ): Promise<{ data: StockMovementRecord[]; total: number }> {
    let data = this.movementsByTenant.get(tenantId) ?? [];
    if (filters.variant) data = data.filter((m) => m.variantId === filters.variant);
    const fromMs = filters.from !== undefined ? Date.parse(filters.from) : Number.NaN;
    const toMs = filters.to !== undefined ? Date.parse(filters.to) : Number.NaN;
    if (!Number.isNaN(fromMs)) data = data.filter((m) => Date.parse(m.createdAt) >= fromMs);
    if (!Number.isNaN(toMs)) data = data.filter((m) => Date.parse(m.createdAt) <= toMs);
    data = data.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = data.length;
    if (filters.page && filters.pageSize) {
      const size = Math.min(filters.pageSize, 100);
      const page = Math.max(filters.page, 1);
      data = data.slice((page - 1) * size, page * size);
    }
    return { data, total };
  }

  async listCategories(tenantId: string): Promise<CategoryRecord[]> {
    return this.categoriesByTenant.get(tenantId) ?? [];
  }

  async createCategory(
    tenantId: string,
    input: { name: string; parentId?: string; sortOrder?: number }
  ): Promise<CategoryRecord> {
    const list = this.categoriesByTenant.get(tenantId) ?? [];
    const trimmed = input.name.trim();
    if (list.some((c) => c.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      const err = new Error('DUPLICATE_RESOURCE') as Error & { code?: string };
      err.code = '23505';
      throw err;
    }
    const cat: CategoryRecord = {
      id: randomUUID(),
      tenantId,
      name: trimmed,
      parentId: input.parentId,
      sortOrder: input.sortOrder ?? 0
    };
    list.push(cat);
    this.categoriesByTenant.set(tenantId, list);
    return cat;
  }

  async updateCategory(
    tenantId: string,
    categoryId: string,
    input: { name?: string; parentId?: string; sortOrder?: number }
  ): Promise<CategoryRecord | undefined> {
    const list = this.categoriesByTenant.get(tenantId) ?? [];
    const cat = list.find((c) => c.id === categoryId);
    if (!cat) return undefined;
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (list.some((c) => c.id !== categoryId && c.name.trim().toLowerCase() === trimmed.toLowerCase())) {
        const err = new Error('DUPLICATE_RESOURCE') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
      cat.name = trimmed;
    }
    if (input.parentId !== undefined) cat.parentId = input.parentId;
    if (input.sortOrder !== undefined) cat.sortOrder = input.sortOrder;
    return cat;
  }

  async deleteCategory(tenantId: string, categoryId: string): Promise<boolean> {
    const list = this.categoriesByTenant.get(tenantId) ?? [];
    const idx = list.findIndex((c) => c.id === categoryId);
    if (idx === -1) return false;
    list.splice(idx, 1);
    return true;
  }

  async countLowStock(tenantId: string): Promise<number> {
    let count = 0;
    for (const p of this.products(tenantId)) {
      for (const v of p.variants) {
        if (v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold) count++;
      }
    }
    return count;
  }

  async listLowStock(tenantId: string, limit = 5): Promise<LowStockRecord[]> {
    const rows: LowStockRecord[] = [];
    for (const p of this.products(tenantId)) {
      for (const v of p.variants) {
        if (v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold) {
          rows.push({ sku: v.sku, stock: v.stock, threshold: v.lowStockThreshold, productName: p.name });
        }
      }
    }
    return rows.sort((a, b) => a.stock - a.threshold - (b.stock - b.threshold)).slice(0, limit);
  }

  async adjustStock(
    tenantId: string,
    variantId: string,
    delta: number,
    _reason: string,
    _note: string | undefined,
    _staffId: string,
    allowNegative = false,
    ref?: StockMovementRef
  ): Promise<VariantRecord> {
    const found = await this.findVariant(tenantId, variantId);
    if (!found) {
      throw new Error('VARIANT_NOT_FOUND');
    }
    const variant = found.variant;
    if (delta < 0 && !allowNegative && variant.stock + delta < 0) {
      throw new Error('STOCK_INSUFFICIENT');
    }
    variant.stock += delta;
    // APIDB-018 (Phase 2 item 2.13): record the movement for the ledger read.
    const list = this.movementsByTenant.get(tenantId) ?? [];
    list.push({
      id: randomUUID(),
      variantId,
      sku: variant.sku,
      productName: found.product.name,
      delta,
      reason: _reason,
      refType: ref?.refType ?? null,
      refId: ref?.refId ?? null,
      note: _note ?? null,
      staffId: _staffId,
      createdAt: new Date().toISOString()
    });
    this.movementsByTenant.set(tenantId, list);
    return variant;
  }

  // PERF-004 (4.4): mirror of the typeorm batch lookup — keys lowercased so
  // client-cased ids match, unknown ids omitted.
  async findVariantsForCheckout(
    tenantId: string,
    variantIds: string[]
  ): Promise<Map<string, CheckoutVariantLookup>> {
    const m = new Map<string, CheckoutVariantLookup>();
    for (const id of variantIds) {
      const f = await this.findVariant(tenantId, id);
      if (f) m.set(id.toLowerCase(), f);
    }
    return m;
  }

  // SYS-PERF-001 parity: mirror the TypeORM batch-by-code lookup (matching
  // findVariantByCode's active-barcode-or-SKU semantics). Linear here because
  // the in-memory store has no round-trip cost.
  async findVariantsByCodes(
    tenantId: string,
    codes: string[]
  ): Promise<Map<string, CheckoutVariantLookup>> {
    const m = new Map<string, CheckoutVariantLookup>();
    for (const raw of codes) {
      const code = (raw ?? '').trim();
      if (code.length === 0 || m.has(code)) continue;
      const f = await this.findVariantByCode(tenantId, code);
      if (f) m.set(code, f);
    }
    return m;
  }

  // PERF-004 (4.4): validate the merged delta set first (atomic pre-check —
  // a failure leaves ALL stocks untouched), then apply the merged changes and
  // append one movement per original delta (same ledger shape as typeorm).
  async adjustStocks(
    tenantId: string,
    deltas: { variantId: string; delta: number; reason: string; note?: string; refType?: string; refId?: string | null }[],
    staffId: string
  ): Promise<void> {
    const merged = new Map<string, number>();
    for (const d of deltas) {
      const key = d.variantId.toLowerCase();
      merged.set(key, (merged.get(key) ?? 0) + d.delta);
    }
    for (const [variantId, delta] of merged) {
      const f = await this.findVariant(tenantId, variantId);
      if (!f) throw new Error('VARIANT_NOT_FOUND');
      if (delta < 0 && f.variant.stock + delta < 0) throw new Error('STOCK_INSUFFICIENT');
    }
    for (const [variantId, delta] of merged) {
      const f = await this.findVariant(tenantId, variantId);
      if (!f) throw new Error('VARIANT_NOT_FOUND');
      f.variant.stock += delta;
    }
    const list = this.movementsByTenant.get(tenantId) ?? [];
    for (const d of deltas) {
      const f = await this.findVariant(tenantId, d.variantId);
      if (!f) throw new Error('VARIANT_NOT_FOUND');
      list.push({
        id: randomUUID(),
        variantId: d.variantId,
        sku: f.variant.sku,
        productName: f.product.name,
        delta: d.delta,
        reason: d.reason,
        refType: d.refType ?? null,
        refId: d.refId ?? null,
        note: d.note ?? null,
        staffId,
        createdAt: new Date().toISOString()
      });
    }
    this.movementsByTenant.set(tenantId, list);
  }

  // ---- AUD-C2-023: adjust idempotency ('adjust:' namespace) ----
  // In-memory mirror of the TypeORM implementation (same semantics as the
  // in-memory orders repo's checkout claims).
  private readonly adjustClaimsByTenant = new Map<string, Map<string, { hash: string; createdAt: number; completedAt?: number; response?: unknown }>>();

  // AUD-C4-015: same completion-aware TTLs as the TypeORM adjust path so both
  // implementations agree on the replay window (24h incomplete, 30d complete).
  private pruneAdjustClaims(map: Map<string, { hash: string; createdAt: number; completedAt?: number; response?: unknown }>): void {
    const now = Date.now();
    for (const [key, claim] of map) {
      const ttl = claim.completedAt !== undefined ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
      if (now - claim.createdAt > ttl) map.delete(key);
    }
  }

  async tryClaimAdjust(tenantId: string, key: string, requestHash: string): Promise<boolean> {
    const map = this.adjustClaimsByTenant.get(tenantId) ?? new Map<string, { hash: string; createdAt: number; completedAt?: number; response?: unknown }>();
    this.adjustClaimsByTenant.set(tenantId, map);
    this.pruneAdjustClaims(map);
    const existing = map.get(key);
    if (existing) {
      if (existing.hash !== requestHash) throw new Error('IDEMPOTENCY_KEY_REUSED');
      return false;
    }
    map.set(key, { hash: requestHash, createdAt: Date.now() });
    return true;
  }

  async getAdjustReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined> {
    const entry = this.adjustClaimsByTenant.get(tenantId)?.get(key);
    if (!entry) return undefined;
    if (requestHash && entry.hash !== requestHash) throw new Error('IDEMPOTENCY_KEY_REUSED');
    if (!entry.completedAt) return undefined;
    return entry.response;
  }

  async completeAdjust(tenantId: string, key: string, response: unknown, requestHash: string): Promise<void> {
    const entry = this.adjustClaimsByTenant.get(tenantId)?.get(key);
    if (!entry) return;
    entry.hash = requestHash;
    entry.completedAt = Date.now();
    entry.response = response;
  }

  async releaseAdjust(tenantId: string, key: string): Promise<void> {
    const map = this.adjustClaimsByTenant.get(tenantId);
    if (!map) return;
    const entry = map.get(key);
    // Never delete a COMPLETED claim (AUD-C2-006 mirror).
    if (entry && !entry.completedAt) map.delete(key);
  }
}
