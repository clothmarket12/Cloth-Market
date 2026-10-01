import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CatalogRepository,
  CreateProductRecord,
  LowStockRecord,
  ProductFilters,
  ProductRecord,
  VariantRecord
} from './catalog.repository';

// Dev-only bootstrap so a freshly authenticated tenant sees catalog data.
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
    return { data, total: data.length };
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
      const variant = product.variants.find((v) => v.barcode === code);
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
    reason: string,
    note: string | undefined,
    staffId: string,
    allowNegative = false
  ): Promise<VariantRecord> {
    const found = await this.findVariant(tenantId, variantId);
    if (!found) {
      throw new Error('VARIANT_NOT_FOUND');
    }
    const variant = found.variant;
    // BR-05: negative stock only with the PIN-gated override.
    if (delta < 0 && !allowNegative && variant.stock + delta < 0) {
      throw new Error('STOCK_INSUFFICIENT');
    }
    variant.stock += delta;
    console.log(
      '[DEV STOCK] tenant=' + tenantId + ' variant=' + variant.sku + ' delta=' + delta +
      ' reason=' + reason + ' note=' + (note ?? '') + ' staff=' + staffId
    );
    return variant;
  }
}
