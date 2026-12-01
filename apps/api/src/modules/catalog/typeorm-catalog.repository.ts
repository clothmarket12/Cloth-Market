import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, SelectQueryBuilder } from 'typeorm';
import { withRead, withTx } from '../../database/tx-context';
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

  private toVariantRecord(v: VariantEntity, barcodeCode?: string): VariantRecord {
    return {
      id: v.id,
      sku: v.sku,
      size: v.size ?? undefined,
      color: v.color ?? undefined,
      pricePaisa: v.pricePaisa,
      compareAtPaisa: v.compareAtPaisa ?? undefined,
      stock: v.stock,
      lowStockThreshold: v.lowStockThreshold,
      barcode: barcodeCode ?? v.barcodes?.[0]?.code
    };
  }

  private toProductRecord(p: ProductEntity, barcodeByVariant?: Map<string, string>): ProductRecord {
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
      variants: (p.variants ?? []).map((v) => this.toVariantRecord(v, barcodeByVariant?.get(v.id))),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString()
    };
  }

  // F-47 / F-59: Category filter + SQL pagination on products.
  // PERF-021: no barcodes eager join (row multiplication + full barcode
  // payload per page) — primary barcodes for the page are fetched in one
  // batch query; the count runs on a join-free QB; (createdAt DESC,
  // id DESC) ordering is deterministic so OFFSET pages never overlap or
  // drop rows.
  async listProducts(tenantId: string, filters: ProductFilters): Promise<{ data: ProductRecord[]; total: number }> {
    return withRead(this.dataSource, tenantId, async (em) => {
      const searchExists = `EXISTS (
        SELECT 1 FROM products p2
        LEFT JOIN variants v2 ON v2.product_id = p2.id
        LEFT JOIN barcodes b2 ON b2.variant_id = v2.id
        WHERE p2.id = p.id
          AND (p2.name ILIKE :q OR v2.sku ILIKE :q OR b2.code ILIKE :q)
      )`;
      const applyFilters = (qb: SelectQueryBuilder<ProductEntity>) => {
        if (filters.status) qb.andWhere('p.status = :status', { status: filters.status });
        if (filters.category && UUID_RE.test(filters.category)) {
          qb.andWhere('p.categoryId = :category', { category: filters.category });
        }
        if (filters.search) qb.andWhere(searchExists, { q: '%' + filters.search + '%' });
      };

      const countQb = em
        .getRepository(ProductEntity)
        .createQueryBuilder('p')
        .where('p.tenantId = :tenantId', { tenantId });
      applyFilters(countQb);
      const total = await countQb.getCount();

      const qb = em
        .getRepository(ProductEntity)
        .createQueryBuilder('p')
        .leftJoinAndSelect('p.variants', 'v')
        .where('p.tenantId = :tenantId', { tenantId })
        .orderBy('p.createdAt', 'DESC')
        .addOrderBy('p.id', 'DESC');
      applyFilters(qb);
      if (filters.page && filters.pageSize) {
        const size = Math.min(Math.max(Math.floor(filters.pageSize), 1), 100);
        const page = Math.max(Math.floor(filters.page), 1);
        qb.skip((page - 1) * size).take(size);
      }
      const rows = await qb.getMany();
      const variantIds = rows.flatMap((p) => (p.variants ?? []).map((v) => v.id));
      const barcodeRows: { variant_id: string; code: string }[] = variantIds.length
        ? await em.query(
            `SELECT DISTINCT ON (variant_id) variant_id::text AS variant_id, code
               FROM barcodes
              WHERE tenant_id = $1 AND variant_id = ANY($2::uuid[])
              ORDER BY variant_id, is_active DESC, created_at ASC`,
            [tenantId, variantIds]
          )
        : [];
      const barcodeByVariant = new Map(barcodeRows.map((r) => [r.variant_id, r.code]));
      const data = rows.map((p) => this.toProductRecord(p, barcodeByVariant));
      return { data, total };
    });
  }

  async findProduct(tenantId: string, productId: string): Promise<ProductRecord | undefined> {
    return withRead(this.dataSource, tenantId, async (em) => {
      const p = await em.getRepository(ProductEntity).findOne({
        where: { id: productId, tenantId },
        relations: { variants: { barcodes: true } }
      });
      return p ? this.toProductRecord(p) : undefined;
    });
  }

  async findVariant(tenantId: string, variantId: string) {
    return withRead(this.dataSource, tenantId, async (em) => {
      const v = await em.getRepository(VariantEntity).findOne({
        where: { id: variantId, tenantId },
        relations: { product: true, barcodes: true }
      });
      if (!v) return undefined;
      return { product: this.toProductRecord(v.product), variant: this.toVariantRecord(v) };
    });
  }

  async findVariantByCode(tenantId: string, code: string) {
    return withRead(this.dataSource, tenantId, async (em) => {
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
    return withRead(this.dataSource, tenantId, async (em) => {
      const v = await em.getRepository(VariantEntity).findOne({
        where: { sku, tenantId },
        relations: { product: true, barcodes: true }
      });
      if (!v) return undefined;
      return { product: this.toProductRecord(v.product), variant: this.toVariantRecord(v) };
    });
  }

  // PERF-004 (4.4): one SELECT for the whole cart. Keys are lowercased
  // (uuid::text is lowercase on the wire) so client-cased lookups match.
  async findVariantsForCheckout(
    tenantId: string,
    variantIds: string[]
  ): Promise<Map<string, CheckoutVariantLookup>> {
    const ids = variantIds.map((id) => id.toLowerCase()).filter((id) => UUID_RE.test(id));
    if (ids.length === 0) return new Map();
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: {
        id: string;
        sku: string;
        stock: number;
        low_stock_threshold: number;
        price_paisa: string;
        product_name: string;
        product_status: string;
        tax_class: string;
      }[] = await em.query(
        `SELECT v.id::text AS id, v.sku, v.stock, v.low_stock_threshold, v.price_paisa::text AS price_paisa,
                p.name AS product_name, p.status AS product_status, p.tax_class
           FROM variants v JOIN products p ON p.id = v.product_id
          WHERE v.tenant_id = $1 AND v.id = ANY($2::uuid[])`,
        [tenantId, ids]
      );
      const map = new Map<string, CheckoutVariantLookup>();
      for (const r of rows) {
        map.set(r.id, {
          product: { name: r.product_name, status: r.product_status as ProductRecord['status'], taxClass: r.tax_class },
          variant: {
            id: r.id,
            sku: r.sku,
            stock: r.stock,
            lowStockThreshold: r.low_stock_threshold,
            pricePaisa: Number(r.price_paisa)
          }
        });
      }
      return map;
    });
  }

  // SYS-PERF-001: one SELECT resolves every scanned/typed code (active barcode
  // or SKU) in a cart. Archived products are excluded to match
  // findVariantByCode's contract (a retired product yields VARIANT_NOT_FOUND).
  // The map is keyed by the SKU and by each matched active barcode code.
  async findVariantsByCodes(
    tenantId: string,
    codes: string[]
  ): Promise<Map<string, CheckoutVariantLookup>> {
    const wanted = [...new Set(codes.map((c) => (c ?? '').trim()).filter((c) => c.length > 0))];
    const map = new Map<string, CheckoutVariantLookup>();
    if (wanted.length === 0) return map;
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: {
        id: string;
        sku: string;
        stock: number;
        low_stock_threshold: number;
        price_paisa: string;
        product_name: string;
        product_status: string;
        tax_class: string;
        matched_codes: string[] | null;
      }[] = await em.query(
        `SELECT v.id::text AS id, v.sku, v.stock, v.low_stock_threshold, v.price_paisa::text AS price_paisa,
                p.name AS product_name, p.status AS product_status, p.tax_class,
                (SELECT array_agg(b.code) FROM barcodes b
                  WHERE b.variant_id = v.id AND b.tenant_id = $1 AND b.is_active = true
                    AND b.code = ANY($2::text[])) AS matched_codes
           FROM variants v JOIN products p ON p.id = v.product_id
          WHERE v.tenant_id = $1 AND p.status <> 'archived'
            AND (v.sku = ANY($2::text[])
                 OR EXISTS (SELECT 1 FROM barcodes b2
                             WHERE b2.variant_id = v.id AND b2.tenant_id = $1
                               AND b2.is_active = true AND b2.code = ANY($2::text[])))`,
        [tenantId, wanted]
      );
      for (const r of rows) {
        const lookup: CheckoutVariantLookup = {
          product: { name: r.product_name, status: r.product_status as ProductRecord['status'], taxClass: r.tax_class },
          variant: {
            id: r.id,
            sku: r.sku,
            stock: r.stock,
            lowStockThreshold: r.low_stock_threshold,
            pricePaisa: Number(r.price_paisa)
          }
        };
        if (wanted.includes(r.sku)) map.set(r.sku, lookup);
        for (const code of r.matched_codes ?? []) {
          if (wanted.includes(code)) map.set(code, lookup);
        }
      }
      return map;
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
    return withRead(this.dataSource, tenantId, async (em) => {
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
    return withRead(this.dataSource, tenantId, async (em) => {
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
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: { count: string }[] = await em.query(
        'SELECT count(*)::text AS count FROM variants WHERE tenant_id = $1 AND low_stock_threshold > 0 AND stock <= low_stock_threshold',
        [tenantId]
      );
      return Number(rows[0].count);
    });
  }

  async listLowStock(tenantId: string, limit = 5): Promise<LowStockRecord[]> {
    return withRead(this.dataSource, tenantId, async (em) => {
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

  // SYS2-PERF-001: low-stock alerts are threshold-crossing events, not a
  // per-adjustment echo. Returns true only when this write moved the variant
  // from above the threshold to at/below it, OR when the variant is already
  // low and no low_stock notification for that SKU was created in the last
  // 24h (cooldown). Repeat sales of an already-low SKU therefore write no
  // notification and no outbox row inside the checkout transaction.
  private async shouldNotifyLowStock(
    em: import('typeorm').EntityManager,
    tenantId: string,
    sku: string,
    threshold: number,
    postStock: number,
    preStock: number
  ): Promise<boolean> {
    if (threshold <= 0 || postStock > threshold) return false;
    if (preStock > threshold) return true; // genuine crossing
    const rows: { one: number }[] = await em.query(
      `SELECT 1 AS one
         FROM notifications
        WHERE tenant_id = $1
          AND template = 'low_stock'
          AND payload->>'sku' = $2
          AND created_at > now() - interval '24 hours'
        LIMIT 1`,
      [tenantId, sku]
    );
    return !rows || rows.length === 0;
  }

  // DB-007 (6.30) single-writer invariant: variants.stock may only change
  // through createVariant (initial stock), adjustStock (this method — the
  // only negative-stock override path, PIN-gated by the caller) and
  // adjustStocks (batch path, NO override). No other SQL/entity code writes
  // variants.stock — grep-verified. Keep it that way.
  async adjustStock(
    tenantId: string,
    variantId: string,
    delta: number,
    reason: string,
    note: string | undefined,
    staffId: string,
    allowNegative = false,
    ref?: StockMovementRef
  ): Promise<VariantRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const guard = delta < 0 && !allowNegative ? ' AND stock >= ' + Math.abs(delta) : '';
      // PERF-004: RETURNING carries the full record so the trailing re-read
      // (an extra query) is dropped; the returned variant keeps pricePaisa.
      const raw: { id: string; sku: string; stock: number; low_stock_threshold: number; price_paisa: string }[] =
        await em.query(
          'UPDATE variants SET stock = stock + $1, updated_at = now() WHERE id = $2 AND tenant_id = $3' +
            guard +
            ' RETURNING id::text AS id, sku, stock, low_stock_threshold, price_paisa::text AS price_paisa',
          [delta, variantId, tenantId]
        );
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      if (!rows || rows.length === 0) {
        throw new Error(delta < 0 ? 'STOCK_INSUFFICIENT' : 'VARIANT_NOT_FOUND');
      }
      // DB-009 (6.31): the ledger row carries the business-document reference
      // so stock_movements can be joined back to order/invoice/return.
      const refType = ref?.refType ?? null;
      const refId = ref?.refId ?? null;
      await em.save(
        em.create(StockMovementEntity, {
          id: randomUUID(),
          tenantId,
          variantId,
          delta,
          reason,
          refType,
          refId: refId && UUID_RE.test(refId) ? refId : null,
          note: note ?? null,
          staffId: UUID_RE.test(staffId ?? '') ? staffId : null,
          createdAt: new Date()
        })
      );
      const after = rows[0];
      // SYS2-PERF-001: notify on the threshold CROSSING (previous stock was
      // above, new stock is at/below), not on every adjustment of an
      // already-low item. pre-state = post-state minus the applied delta.
      if (await this.shouldNotifyLowStock(em, tenantId, after.sku, after.low_stock_threshold, after.stock, after.stock - delta)) {
        await this.notifications.send({
          tenantId,
          channel: 'in_app',
          template: 'low_stock',
          recipient: 'shop',
          payload: { sku: after.sku, stock: after.stock }
        });
      }
      return {
        id: after.id,
        sku: after.sku,
        stock: after.stock,
        lowStockThreshold: after.low_stock_threshold,
        pricePaisa: Number(after.price_paisa)
      };
    });
  }

  // PERF-004 (4.4): batch stock adjustment — one guarded UPDATE (merged by
  // variantId so repeated deltas cannot be silently dropped by the unnest
  // join) plus one multi-row movements INSERT. A guard failure throws inside
  // the ambient transaction, so every stock change rolls back together.
  // DB-007 (6.30): the batch writer hard-guards (delta >= 0 OR stock + delta
  // >= 0) with NO override — sell-side flows must never drive stock negative;
  // only the PIN-gated single adjustStock path may (and marks its ledger row).
  async adjustStocks(
    tenantId: string,
    deltas: { variantId: string; delta: number; reason: string; note?: string; refType?: string; refId?: string | null }[],
    staffId: string
  ): Promise<void> {
    // PERF-004 review fix: lowercase client-cased ids so the byId guard
    // below always matches the DB-cased (lowercase) RETURNING rows.
    const rows = deltas
      .map((d) => ({ ...d, variantId: d.variantId.toLowerCase() }))
      .filter((d) => UUID_RE.test(d.variantId));
    if (rows.length === 0) return;
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // PERF-004 review fix: UPDATE ... FROM unnest() applies exactly one
      // join row per target row, so unmerged duplicate variantIds would
      // silently under-apply stock while the guard below still passed
      // (legacy order lines written before line-merge can repeat a
      // variantId). Merge by SUM for the UPDATE; the ledger INSERT below
      // keeps one movement row per original delta.
      const merged = new Map<string, number>();
      for (const d of rows) merged.set(d.variantId, (merged.get(d.variantId) ?? 0) + d.delta);
      const uIds = [...merged.keys()];
      const uDeltas = [...merged.values()];
      const raw: { id: string; sku: string; stock: number; low_stock_threshold: number }[] = await em.query(
        `UPDATE variants v SET stock = v.stock + d.dq, updated_at = now()
           FROM unnest($2::uuid[], $3::int[]) AS d(vid, dq)
          WHERE v.id = d.vid AND v.tenant_id = $1 AND (d.dq >= 0 OR v.stock + d.dq >= 0)
          RETURNING v.id::text AS id, v.sku, v.stock, v.low_stock_threshold`,
        [tenantId, uIds, uDeltas]
      );
      const updated = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      const byId = new Map(updated.map((u) => [u.id, u]));
      for (const d of rows) {
        if (!byId.has(d.variantId)) throw new Error(d.delta < 0 ? 'STOCK_INSUFFICIENT' : 'VARIANT_NOT_FOUND');
      }
      await em.query(
        `INSERT INTO stock_movements (id, tenant_id, variant_id, delta, reason, ref_type, ref_id, note, staff_id, created_at)
         SELECT gen_random_uuid(), $1, d.vid, d.dq, d.rsn::stock_reason, d.rt, d.rid, d.nt, $6::uuid, now()
           FROM unnest($2::uuid[], $3::int[], $4::text[], $5::text[], $7::text[], $8::uuid[]) AS d(vid, dq, rsn, nt, rt, rid)`,
        [
          tenantId,
          rows.map((r) => r.variantId),
          rows.map((r) => r.delta),
          rows.map((r) => r.reason),
          rows.map((r) => r.note ?? null),
          UUID_RE.test(staffId ?? '') ? staffId : null,
          rows.map((r) => r.refType ?? null),
          rows.map((r) => (r.refId && UUID_RE.test(r.refId) ? r.refId : null))
        ]
      );
      for (const u of updated) {
        // SYS2-PERF-001: reserveForCheckout (POS + storefront) lands here for
        // every sale, so a per-sale notification on an already-low variant
        // wrote two rows inside every checkout transaction. Notify only when
        // this batch crosses the threshold (pre-state recovered from the
        // summed delta); repeats within 24h are suppressed.
        const preStock = u.stock - (merged.get(u.id) ?? 0);
        if (await this.shouldNotifyLowStock(em, tenantId, u.sku, u.low_stock_threshold, u.stock, preStock)) {
          await this.notifications.send({
            tenantId,
            channel: 'in_app',
            template: 'low_stock',
            recipient: 'shop',
            payload: { sku: u.sku, stock: u.stock }
          });
        }
      }
    });
  }

  // ---- AUD-C2-023: adjust idempotency ('adjust:' namespace) ----
  // Same table + semantics as the checkout claims (migration 012) so a
  // retried manual stock adjustment replays its stored result instead of
  // double-applying the delta.
  //
  // AUD-C4-015: retention is explicit and symmetric with tryClaimCheckout —
  // INCOMPLETE claims are pruned at 24h (they can only block a retry), while
  // COMPLETED claims (the replay source) are retained for 30 days. Previously
  // the adjust namespace relied on the checkout path's prune, so tenants with
  // no checkout traffic never pruned and a stale incomplete claim could 409
  // ADJUST_IN_PROGRESS indefinitely.
  async tryClaimAdjust(tenantId: string, key: string, requestHash: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        `DELETE FROM checkout_idempotency
          WHERE tenant_id = $1
            AND (
              (completed_at IS NULL AND created_at < now() - interval '24 hours')
              OR (completed_at IS NOT NULL AND created_at < now() - interval '30 days')
            )`,
        [tenantId]
      );
      const rows: { key: string }[] = await em.query(
        'INSERT INTO checkout_idempotency (tenant_id, key, response) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING RETURNING key',
        [tenantId, key, JSON.stringify({ __request_hash: requestHash })]
      );
      if (rows.length === 0) {
        const existing: { hash: string | null }[] = await em.query(
          "SELECT response->>'__request_hash' AS hash FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2",
          [tenantId, key]
        );
        if (existing[0]?.hash && existing[0].hash !== requestHash) {
          throw new Error('IDEMPOTENCY_KEY_REUSED');
        }
      }
      return rows.length > 0;
    });
  }

  async getAdjustReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { response: Record<string, unknown> | null; completed_at: Date | null }[] = await em.query(
        'SELECT response, completed_at FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2',
        [tenantId, key]
      );
      if (!rows[0]) return undefined;
      const stored = rows[0].response;
      const storedHash =
        stored && typeof stored === 'object' ? (stored.__request_hash as string | undefined) : undefined;
      if (storedHash && requestHash && storedHash !== requestHash) {
        throw new Error('IDEMPOTENCY_KEY_REUSED');
      }
      if (!rows[0].completed_at) return undefined;
      const { __request_hash: _dropped, ...rest } = (stored ?? {}) as Record<string, unknown>;
      return Object.keys(rest).length > 0 ? rest : undefined;
    });
  }

  async completeAdjust(tenantId: string, key: string, response: unknown, requestHash: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const payload =
        response && typeof response === 'object'
          ? { ...(response as Record<string, unknown>), __request_hash: requestHash }
          : response;
      await em.query(
        'UPDATE checkout_idempotency SET response = $3, completed_at = now() WHERE tenant_id = $1 AND key = $2',
        [tenantId, key, JSON.stringify(payload)]
      );
    });
  }

  async releaseAdjust(tenantId: string, key: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // AUD-C2-006: never delete a COMPLETED claim.
      await em.query('DELETE FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2 AND completed_at IS NULL', [
        tenantId,
        key
      ]);
    });
  }
}
