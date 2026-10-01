import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { withTx } from '../../database/tx-context';
import { NotificationService } from '../notifications/notifications.service';

// Dev identities ('owner-1') are not UUIDs; the users table will provide
// real UUIDs — normalize non-UUID actor references to NULL at the DB boundary.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { BarcodeEntity } from './entities/barcode.entity';
import { ProductEntity } from './entities/product.entity';
import { StockMovementEntity } from './entities/stock-movement.entity';
import { VariantEntity } from './entities/variant.entity';
import {
  CatalogRepository,
  CreateProductRecord,
  LowStockRecord,
  ProductFilters,
  ProductRecord,
  VariantRecord
} from './catalog.repository';

// TypeORM-backed catalog repository. Tenant isolation layer 4 (row-level
// security) requires the app.tenant_id session variable: each operation runs
// in ONE transaction and sets the GUC transaction-locally at its start, so
// pooled connections never leak tenant context between requests.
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
      if (filters.search) {
        // FR-CAT-002: search covers name, SKU, and barcode (web POS scan path).
        qb.andWhere('(p.name ILIKE :q OR v.sku ILIKE :q OR b.code ILIKE :q)', { q: '%' + filters.search + '%' });
      }
      const rows = await qb.getMany();
      const data = rows.map((p) => this.toProductRecord(p));
      return { data, total: data.length };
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
        .andWhere('b.code = :code', { code })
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
        categoryId: input.categoryId ?? null,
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
            type: 'Code128',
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

  // FR-CAT-005: variants at or below their threshold, worst first.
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
      // BR-05: deductions may not drive stock negative without a PIN-gated
      // override (the controller enforces the PIN before allowNegative=1).
      const guard = delta < 0 && !allowNegative ? ' AND stock >= ' + Math.abs(delta) : '';
      const raw: { id: string; sku: string; stock: number; low_stock_threshold: number }[] = await em.query(
        'UPDATE variants SET stock = stock + $1, updated_at = now() WHERE id = $2 AND tenant_id = $3' + guard + ' RETURNING id, sku, stock, low_stock_threshold',
        [delta, variantId, tenantId]
      );
      // The driver returns UPDATE ... RETURNING rows one level deeper than
      // plain SELECT rows; normalize either shape (admin.service pattern).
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
      // FR-CAT-005/BR-08: alert whenever any stock movement (POS sale,
      // checkout, adjustment, restock) leaves the variant at/below threshold.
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
