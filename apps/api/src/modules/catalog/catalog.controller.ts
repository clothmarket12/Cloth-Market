import { Body, Controller, Get, Headers, HttpException, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { CatalogRepository } from './catalog.repository';
import { AdjustStockDto, CreateProductDto } from './dto/catalog.dto';

@Controller('products')
export class CatalogController {
  constructor(
    private readonly repo: CatalogRepository,
    private readonly audit: AuditService,
    private readonly pin: PinService
  ) {}

  @Get()
  async list(
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    const result = await this.repo.listProducts(ctx.tenantId, { search, category, status });
    const size = Math.min(Number(pageSize) || 20, 100);
    const p = Math.max(Number(page) || 1, 1);
    const start = (p - 1) * size;
    return {
      data: result.data.slice(start, start + size),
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
  async create(@Body() dto: CreateProductDto) {
    const ctx = requireTenant();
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

  @Post(':productId/variants/:variantId/stock/adjust')
  async adjust(
    @Param('variantId') variantId: string,
    @Body() dto: AdjustStockDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    const found = await this.repo.findVariant(ctx.tenantId, variantId);
    if (!found) throw new NotFoundException('Variant not found');
    // BR-05/BR-10: negative stock requires an explicit override + staff PIN.
    const wouldGoNegative = dto.delta < 0 && found.variant.stock + dto.delta < 0;
    if (wouldGoNegative) {
      if (!dto.allow_negative) {
        throw new HttpException(
          { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock (negative stock requires a PIN-gated override)' },
          409
        );
      }
      if (!this.pin.checkElevation(elevationToken, 'pos_sensitive')) {
        throw new HttpException(
          { code: 'PIN_REQUIRED', message: 'Staff PIN required to drive stock negative', field: 'stock' },
          403
        );
      }
    }
    const updated = await this.repo.adjustStock(
      ctx.tenantId,
      variantId,
      dto.delta,
      dto.reason,
      dto.note,
      ctx.userId,
      dto.allow_negative === true
    );
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'stock.adjust',
      resource: 'variant/' + variantId,
      reason: dto.reason,
      after: { stock: updated.stock }
    });
    // BR-08: the low-stock alert lives in adjustStock itself (repository),
    // so POS sales, storefront checkouts, and restocks all trigger it.
    return { variant_id: variantId, stock: updated.stock };
  }
}
