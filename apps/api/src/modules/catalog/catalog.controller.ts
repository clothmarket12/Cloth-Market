import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { memoryStorage } from 'multer';
import { AuditService } from '../../common/audit/audit.service';
import { MAX_MEDIA_BYTES } from '../../common/media/media.config';
import { UnitOfWork } from '../../database/unit-of-work';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { BillingRepository } from '../billing/billing.repository';
import { CatalogRepository } from './catalog.repository';
import { CatalogService } from './catalog.service';
import {
  AdjustStockDto,
  CatalogListQueryDto,
  CategoryDto,
  CreateProductDto,
  PresignedMediaUrlDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateVariantDto,
  VariantInputDto
} from './dto/catalog.dto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('products')
export class CatalogController {
  constructor(
    private readonly repo: CatalogRepository,
    private readonly audit: AuditService,
    private readonly pin: PinService,
    @Optional() private readonly billing?: BillingRepository,
    // AUD-C3-010: the adjust claim/mutation/complete sequence must share one
    // transaction (DatabaseModule is @Global, so Nest always injects this;
    // direct unit construction may omit it and falls back to no ambient UoW).
    @Optional() private readonly uow?: UnitOfWork
  ) {}

  private runAtomic<T>(fn: () => Promise<T>): Promise<T> {
    return this.uow ? this.uow.run(fn) : fn();
  }

  @Get()
  async list(@Query() query: CatalogListQueryDto) {
    const { search, category, status, page, page_size: pageSize } = query;
    const ctx = requireTenant();
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const result = await this.repo.listProducts(ctx.tenantId, {
      search,
      category,
      status,
      page: p,
      pageSize: size
    });
    return {
      data: result.data,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  @Get(':productId')
  async get(@Param('productId') productId: string) {
    const ctx = requireTenant();
    const product = await this.repo.findProduct(ctx.tenantId, productId);
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  @Post()
  @UseGuards(OwnerGuard)
  async create(@Body() dto: CreateProductDto) {
    const ctx = requireTenant();
    // F-024: Enforce subscription plan product limit when an active subscription is present.
    if (this.billing) {
      const sub = await this.billing.getSubscription(ctx.tenantId);
      if (sub) {
        const plans = await this.billing.listPlans();
        const plan = plans.find((p) => p.id === sub.planId);
        const maxProducts = plan?.limits?.products;
        if (typeof maxProducts === 'number' && maxProducts > 0) {
          const current = await this.repo.listProducts(ctx.tenantId, { page: 1, pageSize: 1 });
          if (current.total >= maxProducts) {
            throw new HttpException(
              {
                code: 'PLAN_LIMIT_EXCEEDED',
                message: `Product limit (${maxProducts}) reached for your ${plan?.name ?? 'current'} plan`
              },
              403
            );
          }
        }
      }
    }
    const product = await this.repo.createProduct(ctx.tenantId, { ...dto });
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'product.create',
      resource: 'product/' + product.id,
      after: { name: product.name }
    });
    return product;
  }

  @Patch(':productId')
  @UseGuards(OwnerGuard)
  async update(@Param('productId') productId: string, @Body() dto: UpdateProductDto) {
    const ctx = requireTenant();
    const updated = await this.repo.updateProduct(ctx.tenantId, productId, dto);
    if (!updated) throw new NotFoundException('Product not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'product.update',
      resource: 'product/' + productId,
      after: { ...dto }
    });
    return updated;
  }

  @Delete(':productId')
  @UseGuards(OwnerGuard)
  async archive(@Param('productId') productId: string) {
    const ctx = requireTenant();
    const ok = await this.repo.deleteProduct(ctx.tenantId, productId);
    if (!ok) throw new NotFoundException('Product not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'product.archive',
      resource: 'product/' + productId
    });
    return { archived: true };
  }

  @Patch(':productId/variants/:variantId')
  @UseGuards(OwnerGuard)
  async updateVariant(
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto
  ) {
    const ctx = requireTenant();
    const updated = await this.repo.updateVariant(ctx.tenantId, productId, variantId, dto);
    if (!updated) throw new NotFoundException('Variant not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'variant.update',
      resource: 'variant/' + variantId,
      after: { ...dto }
    });
    return updated;
  }

  // APIDB-018 (Phase 2 item 2.13): add a variant row to an existing product.
  @Post(':productId/variants')
  @UseGuards(OwnerGuard)
  async addVariant(@Param('productId') productId: string, @Body() dto: VariantInputDto) {
    const ctx = requireTenant();
    const variant = await this.repo.createVariant(ctx.tenantId, productId, { ...dto });
    if (!variant) throw new NotFoundException('Product not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'variant.create',
      resource: 'variant/' + variant.id,
      after: { sku: variant.sku, pricePaisa: variant.pricePaisa }
    });
    return variant;
  }

  @Post(':productId/variants/:variantId/stock/adjust')
  async adjust(
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() dto: AdjustStockDto,
    @Headers('x-elevation-token') elevationToken?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    const ctx = requireTenant();
    // AUD-C2-023: idempotent manual adjustments — the mobile client sends a
    // stable per-dialog key, so a retried request (lost response, timeout)
    // replays the stored result instead of double-applying the delta. The
    // hash covers the state-changing fields only (NOT the single-use
    // elevation token, which legitimately varies across retries).
    const nsKey = idempotencyKey ? 'adjust:' + idempotencyKey : undefined;
    const requestHash = nsKey
      ? createHash('sha256')
          .update(JSON.stringify({ variantId, delta: dto.delta, reason: dto.reason, allow_negative: dto.allow_negative }))
          .digest('hex')
      : undefined;
    if (nsKey) {
      try {
        const replay = await this.repo.getAdjustReplay(ctx.tenantId, nsKey, requestHash);
        if (replay) return replay;
      } catch (err) {
        if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
          throw new HttpException(
            { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different adjustment payload' },
            409
          );
        }
        throw err;
      }
    }
    const found = await this.repo.findVariant(ctx.tenantId, variantId);
    if (!found) throw new NotFoundException('Variant not found');
    // F-083: Verify productId matches the variant's parent product when a product UUID is supplied.
    if (productId && UUID_RE.test(productId) && found.product.id !== productId) {
      throw new NotFoundException('Variant does not belong to specified product');
    }
    // BR-05/BR-10 / F-18: negative stock requires an explicit override + single-use staff PIN elevation.
    const wouldGoNegative = dto.delta < 0 && found.variant.stock + dto.delta < 0;
    if (wouldGoNegative) {
      if (!elevationToken) {
        throw new HttpException(
          { code: 'PIN_REQUIRED', message: 'Staff PIN required to drive stock negative', field: 'stock' },
          403
        );
      }
      if (!dto.allow_negative) {
        throw new HttpException(
          { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock (negative stock requires a PIN-gated override)' },
          409
        );
      }
      if (!(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', ctx.tenantId, true))) {
        throw new HttpException(
          { code: 'PIN_REQUIRED', message: 'Elevation token has already been used', field: 'stock' },
          403
        );
      }
    }
    // DB-007 (6.30): mark the ledger row itself so a negative-stock override
    // is self-evident in stock_movements (not only in the audit log).
    const note = dto.allow_negative === true
      ? (dto.note ? dto.note + ' [negative-stock override]' : '[negative-stock override]')
      : dto.note;
    // AUD-C2-023 / AUD-C3-010: claim + mutation + complete must commit or roll
    // back TOGETHER. Running them in three independent withTx transactions let
    // an ambiguous commit (or a completeAdjust retry exhaustion) leave the
    // delta committed while the catch deleted the still-incomplete claim, so a
    // client retry double-applied. pos.service's checkout uses the same
    // single-uow topology (claim + mutation + complete inside one uow.run);
    // withTx joins this ambient transaction so the repository calls below all
    // share it.
    try {
      return await this.runAtomic(async () => {
      // Claim ownership inside the mutation so a concurrent duplicate cannot
      // double-apply; release only when THIS request claimed (the C1-012
      // ownership lesson applied to the adjust namespace).
      let ownedClaim = false;
      // `applied` distinguishes "claimed but nothing written" (safe to release)
      // from "delta committed" (never release — the claim must survive so a
      // retry replays instead of re-applying). With the ambient UoW the release
      // also rolls back with the transaction; this flag keeps the no-UoW unit
      // path safe too.
      let applied = false;
      try {
        if (nsKey) {
          ownedClaim = await this.repo.tryClaimAdjust(ctx.tenantId, nsKey, requestHash!);
          if (!ownedClaim) {
            const replay = await this.repo.getAdjustReplay(ctx.tenantId, nsKey, requestHash);
            if (replay) return replay;
            throw new HttpException({ code: 'ADJUST_IN_PROGRESS', message: 'The same adjustment is already being applied' }, 409);
          }
        }
        const updated = await this.repo.adjustStock(
          ctx.tenantId,
          variantId,
          dto.delta,
          dto.reason,
          note,
          ctx.userId,
          dto.allow_negative === true,
          // DB-009 (6.31): manual admin adjustments are 'adjustment' with no
          // business-document reference.
          { refType: 'adjustment', refId: null }
        );
        applied = true;
        this.audit.record({
          actor: ctx.userId,
          tenantId: ctx.tenantId,
          action: 'stock.adjust',
          resource: 'variant/' + variantId,
          reason: dto.reason,
          after: { stock: updated.stock }
        });
        const result = { variant_id: variantId, stock: updated.stock };
        if (nsKey) await this.repo.completeAdjust(ctx.tenantId, nsKey, result, requestHash!);
        return result;
      } catch (err) {
        // Only an unapplied claim is safe to release; releasing after the delta
        // committed is exactly the double-apply this guard closes.
        if (nsKey && ownedClaim && !applied) {
          await this.repo.releaseAdjust(ctx.tenantId, nsKey).catch(() => undefined);
        }
        throw err;
      }
      });
    } catch (err) {
      // AUD-C4-013: a concurrent same-key/different-payload request can win
      // the claim INSIDE runAtomic after both passed the pre-check. Map the
      // raw marker to the documented 409 exactly like checkout/return/void.
      if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
        throw new HttpException(
          { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different adjustment payload' },
          409
        );
      }
      throw err;
    }
  }
}

@Controller('categories')
export class CategoriesController {
  constructor(private readonly repo: CatalogRepository, private readonly audit: AuditService) {}

  @Get()
  list() {
    const ctx = requireTenant();
    return this.repo.listCategories(ctx.tenantId);
  }

  @Post()
  @UseGuards(OwnerGuard)
  async create(@Body() dto: CategoryDto) {
    const ctx = requireTenant();
    const cat = await this.repo.createCategory(ctx.tenantId, {
      name: dto.name,
      parentId: dto.parent_id,
      sortOrder: dto.sort_order
    });
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'category.create',
      resource: 'category/' + cat.id,
      after: { name: cat.name }
    });
    return cat;
  }

  @Patch(':categoryId')
  @UseGuards(OwnerGuard)
  async update(@Param('categoryId') categoryId: string, @Body() dto: UpdateCategoryDto) {
    const ctx = requireTenant();
    const cat = await this.repo.updateCategory(ctx.tenantId, categoryId, {
      name: dto.name,
      parentId: dto.parent_id,
      sortOrder: dto.sort_order
    });
    if (!cat) throw new NotFoundException('Category not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'category.update',
      resource: 'category/' + categoryId
    });
    return cat;
  }

  @Delete(':categoryId')
  @UseGuards(OwnerGuard)
  async remove(@Param('categoryId') categoryId: string) {
    const ctx = requireTenant();
    const ok = await this.repo.deleteCategory(ctx.tenantId, categoryId);
    if (!ok) throw new NotFoundException('Category not found');
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'category.delete',
      resource: 'category/' + categoryId
    });
    return { deleted: true };
  }
}

// PR4-03 / P5-B05: Direct /catalog route prefix controller for media endpoints
@Controller('catalog')
export class CatalogMediaController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post('media/presigned-url')
  @UseGuards(OwnerGuard)
  async presignedUrl(@Body() dto: PresignedMediaUrlDto) {
    const ctx = requireTenant();
    return this.catalogService.generatePresignedMediaUrl(ctx.tenantId, dto);
  }

  // P5-B05 / PR4-03: S3-free local media upload (single multipart field
  // named "file"). Auth mirrors the presigned route. The body is parsed in
  // memory with a 5MB cap (multer -> 413 on overflow) and the mimetype is
  // validated in CatalogService before the file is written to disk.
  @Post('media/upload')
  @UseGuards(OwnerGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_MEDIA_BYTES, files: 1 }
    })
  )
  async uploadMedia(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: { protocol: string; get: (header: string) => string | undefined }
  ) {
    const ctx = requireTenant();
    const saved = await this.catalogService.saveLocalMedia(ctx.tenantId, file);
    // Cycle-1 hardening: never reflect a client-supplied Host header into the
    // returned URL — only loopback hosts are trusted; otherwise the public
    // base comes from PUBLIC_MEDIA_BASE_URL.
    const reqHost = String(req.get('host') ?? '');
    const safeHost = /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i.test(reqHost)
      ? reqHost
      : 'localhost:' + (process.env.PORT ?? 3000);
    const base = (process.env.PUBLIC_MEDIA_BASE_URL || `${req.protocol}://${safeHost}`).replace(/\/+$/, '');
    return {
      url: `${base}/uploads/${saved.storageKey}`,
      storageKey: saved.storageKey,
      contentType: saved.contentType,
      sizeBytes: saved.sizeBytes
    };
  }
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// APIDB-018 (Phase 2 item 2.13): append-only stock ledger read (API-Spec §3).
// Reads stay guard-free like GET /products and GET /barcodes/lookup — any
// tenant-authenticated role; writes keep OwnerGuard.
@Controller('stock-movements')
export class StockMovementsController {
  constructor(private readonly repo: CatalogRepository) {}

  @Get()
  async list(
    @Query('variant') variant?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    for (const [name, value] of [['from', from], ['to', to]] as const) {
      if (value !== undefined && !(ISO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value)))) {
        throw new HttpException(
          { code: 'VALIDATION_ERROR', message: name + ' must be an ISO 8601 date or timestamp', field: name },
          400
        );
      }
    }
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const result = await this.repo.listStockMovements(ctx.tenantId, { variant, from, to, page: p, pageSize: size });
    return {
      data: result.data,
      meta: { page: p, page_size: size, total: result.total }
    };
  }
}

