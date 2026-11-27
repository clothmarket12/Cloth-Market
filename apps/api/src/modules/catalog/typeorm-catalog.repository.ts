import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { withTx } from '../../database/tx-context';
import { NotificationService } from '../notifications/notifications.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function detectBarcodeType(code: string): 'EAN13' | 'UPCA' | 'Code128' {
  const trimmed = (code ?? '').trim();
  if (/^\d{13}$/.test(trimmed)) return 'EAN13';
  if (/^\d{12}$/.test(trimmed)) return 'UPCA';
  return 'Code128';
}
import { BarcodeEntity } from './entities/barcode.entity';
import { ProductEntity } from './entities/product.entity';
import { StockMovementEntity } from './entities/stock-movement.entity';
import { VariantEntity } from './entities/variant.entity';
import {
  CatalogRepository,
  CategoryRecord,
  CreateProductRecord,
  LowStockRecord,
  ProductFilters,
  ProductRecord,
  StockMovementFilters,
  StockMovementRecord,
  UpdateProductRecord,
  UpdateVariantRecord,
  VariantInputRecord,
  VariantRecord
} from './catalog.repository';

@Injectable()
export class TypeOrmCatalogRepository extends CatalogRepository {
  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationService
  ) {
    super();
  }

  private async scope(em: EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  private toVariantRecord(v: VariantEntity): VariantRecord {
    return {
      id: v.id,
      sku: v.sku,
      size: v.size ?? undefined,
      color: v.color ?? undefined,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa ?? undefined,
      stock: v.stock,
      lowStockThreshold: v.lowStockThreshold,
      barcode: v.barcodes?.[0]?.code
    };
  }

  private toProductRecord(p: ProductEntity): ProductRecord {
    return {
      id: p.id,
      tenantId: p.tenantId,
      name: p.name,
      description: p.description,
      brand: p.brand ?? undefined,
      categoryId: p.categoryId ?? undefined,
      taxClass: p.taxClass,
      status: p.status as ProductRecord['status'],
      images: p.images ?? [],
      variants: (p.variants ?? []).map((v) => this.toVariantRecord(v)),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString()
    };
  }

  // F-47 / F-59: Category filter + SQL pagination on products.
  async listProducts(tenantId: string, filters: ProductFilters): Promise<{ data: ProductRecord[]; total: number }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const qb = em
        .getRepository(ProductEntity)
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.variants', 'v')
        .leftJoinAndSelect('v.barcodes', 'b')
        .where('p.tenantId = :tenantId', { tenantId })
        .orderBy('p.createdAt', 'DESC');
      if (filters.status) qb.andWhere('p.status = :status', { status: filters.status });
      if (filters.category && UUID_RE.test(filters.category)) {
        qb.andWhere('p.categoryId = :category', { category: filters.category });
      }
      if (filters.search) {
        qb.andWhere(
          `EXISTS (
             SELECT 1 FROM products p2
             LEFT JOIN variants v2 ON v2.product_id = p2.id
             LEFT JOIN barcodes b2 ON b2.variant_id = v2.id
             WHERE p2.id = p.id
               AND (p2.name ILIKE :q OR v2.sku ILIKE :q OR b2.code ILIKE :q)
           )`,
          { q: '%' + filters.search + '%' }
        );
      }
      const total = await qb.getCount();
      if (filters.page && filters.pageSize) {
        const size = Math.min(Math.max(Math.floor(filters.pageSize), 1), 100);
        const page = Math.max(Math.floor(filters.page), 1);
        qb.skip((page - 1) * size).take(size);
      }
      const rows = await qb.getMany();
      const data = rows.map((p) => this.toProductRecord(p));
      return { data, total };
    });
  }

  async findProduct(tenantId: string, productId: string): Promise<ProductRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const p = await em.getRepository(ProductEntity).findOne({
        where: { id: productId, tenantId },
        relations: { variants: { barcodes: true } }
      });
      return p ? this.toProductRecord(p) : undefined;
    });
  }

  async findVariant(tenantId: string, variantId: string) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const v = await em.getRepository(VariantEntity).findOne({
        where: { id: variantId, tenantId },
        relations: { product: true, barcodes: true }
      });
      if (!v) return undefined;
      return { product: this.toProductRecord(v.product), variant: this.toVariantRecord(v) };
    });
  }

  async findVariantByCode(tenantId: string, code: string) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const v = await em
        .getRepository(VariantEntity)
        .createQueryBuilder('v')
        .leftJoinAndSelect('v.barcodes', 'b')
        .leftJoinAndSelect('v.product', 'p')
        .where('v.tenantId = :tenantId', { tenantId })
        .andWhere("p.status != 'archived'")
        .andWhere('((b.code = :code AND b.isActive = true) OR v.sku = :code)', { code })
        .getOne();
      if (!v) return undefined;
      return { product: this.toProductRecord(v.product), variant: this.toVariantRecord(v) };
    });
  }

  async findVariantBySku(tenantId: string, sku: string) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const v = await em.getRepository(VariantEntity).findOne({
        where: { sku, tenantId },
        relations: { product: true, barcodes: true }
      });
      if (!v) return undefined;
      return { product: this.toProductRecord(v.product), variant: this.toVariantRecord(v) };
    });
  }

  async createProduct(tenantId: string, input: CreateProductRecord): Promise<ProductRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const now = new Date();
      const product = em.create(ProductEntity, {
        id: randomUUID(),
        tenantId,
        name: input.name,
        description: input.description ?? '',
        brand: input.brand ?? null,
        categoryId: input.categoryId && UUID_RE.test(input.categoryId) ? input.categoryId : null,
        taxClass: input.taxClass ?? 'std',
        status: input.status ?? 'draft',
        images: input.images ?? [],
        createdAt: now,
        updatedAt: now
      });
      await em.save(product);

      const variants: VariantRecord[] = [];
      for (const v of input.variants ?? []) {
        const variant = em.create(VariantEntity, {
          id: randomUUID(),
          tenantId,
          productId: product.id,
          sku: v.sku,
          size: v.size ?? null,
          color: v.color ?? null,
          pricePaisa: v.pricePaisa,
          compareAtPaisa: v.compareAtPaisa ?? null,
          stock: v.stock ?? 0,
          lowStockThreshold: v.lowStockThreshold ?? 0,
          createdAt: now,
          updatedAt: now
        });
        await em.save(variant);
        const code = v.barcode ?? v.sku;
        await em.save(
          em.create(BarcodeEntity, {
            id: randomUUID(),
            tenantId,
            variantId: variant.id,
            code,
            type: detectBarcodeType(code),
            isActive: true,
            createdAt: now
          })
        );
        variants.push({
          id: variant.id,
          sku: variant.sku,
          size: variant.size ?? undefined,
          color: variant.color ?? undefined,
          pricePaisa: variant.pricePaisa,
          compareAtPaisa: variant.compareAtPaisa ?? undefined,
          stock: variant.stock,
          lowStockThreshold: variant.lowStockThreshold,
          barcode: code
        });
      }

      return {
        id: product.id,
        tenantId,
        name: input.name,
        description: input.description ?? '',
        brand: input.brand,
        categoryId: input.categoryId,
        taxClass: input.taxClass ?? 'std',
        status: (input.status ?? 'draft') as ProductRecord['status'],
        images: input.images ?? [],
        variants,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      };
    });
  }

  // F-11: Update product fields & lifecycle status (draft / active / archived).
  async updateProduct(tenantId: string, productId: string, input: UpdateProductRecord): Promise<ProductRecord | undefined> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(ProductEntity);
      const existing = await repo.findOne({ where: { id: productId, tenantId } });
      if (!existing) return;
      const patch: Partial<ProductEntity> = { updatedAt: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined) patch.description = input.description;
      if (input.brand !== undefined) patch.brand = input.brand || null;
      if (input.categoryId !== undefined) {
        patch.categoryId = input.categoryId && UUID_RE.test(input.categoryId) ? input.categoryId : null;
      }
      if (input.taxClass !== undefined) patch.taxClass = input.taxClass;
      if (input.status !== undefined) patch.status = input.status;
      if (input.images !== undefined) patch.images = input.images;
      await repo.update({ id: productId, tenantId }, patch);
    });
    return this.findProduct(tenantId, productId);
  }

  async deleteProduct(tenantId: string, productId: string): Promise<boolean> {
    const updated = await this.updateProduct(tenantId, productId, { status: 'archived' });
    return !!updated;
  }

  // F-11: Update variant attributes & pricing.
  async updateVariant(
    tenantId: string,
    productId: string,
    variantId: string,
    input: UpdateVariantRecord
  ): Promise<VariantRecord | undefined> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(VariantEntity);
      const existing = await repo.findOne({ where: { id: variantId, productId, tenantId } });
      if (!existing) return;
      const patch: Partial<VariantEntity> = { updatedAt: new Date() };
      if (input.sku !== undefined) patch.sku = input.sku;
      if (input.size !== undefined) patch.size = input.size || null;
      if (input.color !== undefined) patch.color = input.color || null;
      if (input.pricePaisa !== undefined) patch.pricePaisa = input.pricePaisa;
      if (input.compareAtPaisa !== undefined) patch.compareAtPaisa = input.compareAtPaisa ?? null;
      if (input.lowStockThreshold !== undefined) patch.lowStockThreshold = input.lowStockThreshold;
      await repo.update({ id: variantId, tenantId }, patch);
      if (input.barcode) {
        const bType = detectBarcodeType(input.barcode);
        // F-058: Update only the primary active barcode row (or insert one if none exists).
        const existingBarcodes: { id: string }[] = await em.query(
          'SELECT id::text AS id FROM barcodes WHERE variant_id = $1 AND tenant_id = $2 ORDER BY is_active DESC, created_at ASC LIMIT 1',
          [variantId, tenantId]
        );
        if (existingBarcodes.length > 0) {
          await em.query(
            'UPDATE barcodes SET code = $1, type = $2::barcode_type, is_active = true WHERE id = $3 AND tenant_id = $4',
            [input.barcode, bType, existingBarcodes[0].id, tenantId]
          );
        } else {
          await em.save(
            em.create(BarcodeEntity, {
              id: randomUUID(),
              tenantId,
              variantId,
              code: input.barcode,
              type: bType,
              isActive: true,
              createdAt: new Date()
            })
          );
        }
      }
    });
    const found = await this.findVariant(tenantId, variantId);
    return found?.variant;
  }

  // APIDB-018 (Phase 2 item 2.13): add a variant row to an existing product.
  // Barcode auto-assigns to the SKU (same rule as createProduct). Duplicate SKU
  // or barcode fails closed on the 001 unique indexes (23505 → 409
  // DUPLICATE_RESOURCE via the problem filter).
  async createVariant(tenantId: string, productId: string, input: VariantInputRecord): Promise<VariantRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const product = await em.getRepository(ProductEntity).findOne({ where: { id: productId, tenantId } });
      if (!product) return undefined;
      const now = new Date();
      const variant = em.create(VariantEntity, {
        id: randomUUID(),
        tenantId,
        productId,
        sku: input.sku,
        size: input.size ?? null,
        color: input.color ?? null,
        pricePaisa: input.pricePaisa,
        compareAtPaisa: input.compareAtPaisa ?? null,
        stock: input.stock ?? 0,
        lowStockThreshold: input.lowStockThreshold ?? 0,
        createdAt: now,
        updatedAt: now
      });
      await em.save(variant);
      const code = input.barcode ?? input.sku;
      await em.save(
        em.create(BarcodeEntity, {
          id: randomUUID(),
          tenantId,
          variantId: variant.id,
          code,
          type: detectBarcodeType(code),
          isActive: true,
          createdAt: now
        })
      );
      return {
        id: variant.id,
        sku: variant.sku,
        size: variant.size ?? undefined,
        color: variant.color ?? undefined,
        pricePaisa: variant.pricePaisa,
        compareAtPaisa: variant.compareAtPaisa ?? undefined,
        stock: variant.stock,
        lowStockThreshold: variant.lowStockThreshold,
        barcode: code
      };
    });
  }

  // APIDB-018 (Phase 2 item 2.13): append-only ledger read, newest first.
  // Variant-scoped reads use stock_movements_variant_idx; tenant-scoped reads
  // use the 045 stock_movements_tenant_created_idx.
  async listStockMovements(
    tenantId: string,
    filters: StockMovementFilters
  ): Promise<{ data: StockMovementRecord[]; total: number }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const qb = em
        .getRepository(StockMovementEntity)
        .createQueryBuilder('m')
        .leftJoin(VariantEntity, 'v', 'v.id = m.variantId')
        .leftJoin(ProductEntity, 'p', 'p.id = v.productId')
        .addSelect(['v.sku', 'p.name'])
        .where('m.tenantId = :tenantId', { tenantId })
        .orderBy('m.createdAt', 'DESC');
      if (filters.variant && UUID_RE.test(filters.variant)) {
        qb.andWhere('m.variantId = :variant', { variant: filters.variant });
      }
      if (filters.from && !Number.isNaN(Date.parse(filters.from))) {
        qb.andWhere('m.createdAt >= :from', { from: new Date(filters.from) });
      }
      if (filters.to && !Number.isNaN(Date.parse(filters.to))) {
        qb.andWhere('m.createdAt <= :to', { to: new Date(filters.to) });
      }
      const total = await qb.getCount();
      if (filters.page && filters.pageSize) {
        const size = Math.min(Math.max(Math.floor(filters.pageSize), 1), 100);
        const page = Math.max(Math.floor(filters.page), 1);
        qb.skip((page - 1) * size).take(size);
      }
      const rows = await qb.getRawMany<{
        m_id: string;
        m_variant_id: string;
        m_delta: number | string;
        m_reason: string;
        m_ref_type: string | null;
        m_ref_id: string | null;
        m_note: string | null;
        m_staff_id: string | null;
        m_created_at: Date | string;
        v_sku: string | null;
        p_name: string | null;
      }>();
      return {
        data: rows.map((r) => ({
          id: r.m_id,
          variantId: r.m_variant_id,
          sku: r.v_sku ?? '',
          productName: r.p_name ?? '',
          delta: Number(r.m_delta),
          reason: r.m_reason,
          refType: r.m_ref_type ?? null,
          refId: r.m_ref_id ?? null,
          note: r.m_note ?? null,
          staffId: r.m_staff_id ?? null,
          createdAt: (r.m_created_at instanceof Date ? r.m_created_at : new Date(r.m_created_at)).toISOString()
        })),
        total
      };
    });
  }

  // F-11: Categories CRUD backed by the categories table.
  async listCategories(tenantId: string): Promise<CategoryRecord[]> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { id: string; tenant_id: string; name: string; parent_id: string | null; sort_order: number }[] =
        await em.query(
          `SELECT id::text AS id, tenant_id::text AS tenant_id, name, parent_id::text AS parent_id, sort_order
           FROM categories
           WHERE tenant_id = $1
           ORDER BY sort_order ASC, name ASC`,
          [tenantId]
        );
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        name: r.name,
        slug: r.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        parentId: r.parent_id ?? undefined,
        sortOrder: Number(r.sort_order ?? 0)
      }));
    });
  }

  async createCategory(
    tenantId: string,
    input: { name: string; parentId?: string; sortOrder?: number }
  ): Promise<CategoryRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const dup: { id: string }[] = await em.query(
        'SELECT id::text AS id FROM categories WHERE tenant_id = $1::uuid AND lower(name) = lower($2) LIMIT 1',
        [tenantId, input.name.trim()]
      );
      if (dup.length > 0) {
        const err = new Error('DUPLICATE_RESOURCE') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
      const id = randomUUID();
      const parentId = input.parentId && UUID_RE.test(input.parentId) ? input.parentId : null;
      const sortOrder = input.sortOrder ?? 0;
      const trimmedName = input.name.trim();
      await em.query(
        `INSERT INTO categories (id, tenant_id, name, parent_id, sort_order)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5)`,
        [id, tenantId, trimmedName, parentId, sortOrder]
      );
      return {
        id,
        tenantId,
        name: trimmedName,
        slug: trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        parentId: parentId ?? undefined,
        sortOrder
      };
    });
  }

  async updateCategory(
    tenantId: string,
    categoryId: string,
    input: { name?: string; parentId?: string; sortOrder?: number }
  ): Promise<CategoryRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const existing = await this.listCategories(tenantId);
      const target = existing.find((c) => c.id === categoryId);
      if (!target) return undefined;
      const name = (input.name ?? target.name).trim();
      // P4-M03: Prevent renaming a category to another existing category's name in the same tenant.
      if (input.name !== undefined) {
        const dup = existing.find((c) => c.id !== categoryId && c.name.trim().toLowerCase() === name.toLowerCase());
        if (dup) {
          const err = new Error('DUPLICATE_RESOURCE') as Error & { code?: string };
          err.code = '23505';
          throw err;
        }
      }
      const parentId =
        input.parentId !== undefined
          ? input.parentId && UUID_RE.test(input.parentId)
            ? input.parentId
            : null
          : target.parentId ?? null;
      const sortOrder = input.sortOrder ?? target.sortOrder;
      await em.query(
        `UPDATE categories SET name = $3, parent_id = $4::uuid, sort_order = $5
         WHERE id = $1::uuid AND tenant_id = $2::uuid`,
        [categoryId, tenantId, name, parentId, sortOrder]
      );
      return {
        id: categoryId,
        tenantId,
        name,
        slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        parentId: parentId ?? undefined,
        sortOrder
      };
    });
  }

  async deleteCategory(tenantId: string, categoryId: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(`UPDATE products SET category_id = NULL WHERE tenant_id = $1::uuid AND category_id = $2::uuid`, [
        tenantId,
        categoryId
      ]);
      const raw = await em.query(
        `DELETE FROM categories WHERE id = $1::uuid AND tenant_id = $2::uuid RETURNING id`,
        [categoryId, tenantId]
      );
      const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
      return Array.isArray(rows) && rows.length > 0;
    });
  }

  async countLowStock(tenantId: string): Promise<number> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { count: string }[] = await em.query(
        'SELECT count(*)::text AS count FROM variants WHERE tenant_id = $1 AND low_stock_threshold > 0 AND stock <= low_stock_threshold',
        [tenantId]
      );
      return Number(rows[0].count);
    });
  }

  async listLowStock(tenantId: string, limit = 5): Promise<LowStockRecord[]> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { sku: string; stock: number; threshold: number; product_name: string }[] = await em.query(
        `SELECT v.sku, v.stock, v.low_stock_threshold AS threshold, p.name AS product_name
           FROM variants v
           JOIN products p ON p.id = v.product_id
          WHERE v.tenant_id = $1 AND v.low_stock_threshold > 0 AND v.stock <= v.low_stock_threshold
          ORDER BY (v.stock - v.low_stock_threshold) ASC, v.stock ASC
          LIMIT $2`,
        [tenantId, Math.min(limit, 50)]
      );
      return rows.map((r) => ({
        sku: r.sku,
        stock: r.stock,
        threshold: r.threshold,
        productName: r.product_name
      }));
    });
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
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const guard = delta < 0 && !allowNegative ? ' AND stock >= ' + Math.abs(delta) : '';
      const raw: { id: string; sku: string; stock: number; low_stock_threshold: number }[] = await em.query(
        'UPDATE variants SET stock = stock + $1, updated_at = now() WHERE id = $2 AND tenant_id = $3' + guard + ' RETURNING id, sku, stock, low_stock_threshold',
        [delta, variantId, tenantId]
      );
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      if (!rows || rows.length === 0) {
        throw new Error(delta < 0 ? 'STOCK_INSUFFICIENT' : 'VARIANT_NOT_FOUND');
      }
      await em.save(
        em.create(StockMovementEntity, {
          id: randomUUID(),
          tenantId,
          variantId,
          delta,
          reason,
          refType: null,
          refId: null,
          note: note ?? null,
          staffId: UUID_RE.test(staffId ?? '') ? staffId : null,
          createdAt: new Date()
        })
      );
      const after = rows[0];
      if (after.low_stock_threshold > 0 && after.stock <= after.low_stock_threshold) {
        await this.notifications.send({
          tenantId,
          channel: 'in_app',
          template: 'low_stock',
          recipient: 'shop',
          payload: { sku: after.sku, stock: after.stock }
        });
      }
    });
    const found = await this.findVariant(tenantId, variantId);
    if (!found) throw new Error('VARIANT_NOT_FOUND');
    return found.variant;
  }
}
