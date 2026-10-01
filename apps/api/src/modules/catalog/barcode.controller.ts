import { Controller, Get, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CatalogRepository } from './catalog.repository';

@Controller('barcodes')
export class BarcodeController {
  constructor(private readonly repo: CatalogRepository) {}

  @Get('lookup')
  async lookup(@Query('code') code?: string, @Query('type') type?: string) {
    const ctx = requireTenant();
    if (!code) {
      return { code: 'VALIDATION_ERROR', message: 'code query param is required', suggest_create: false };
    }
    const found = await this.repo.findVariantByCode(ctx.tenantId, code);
    if (!found) {
      // FR-BAR-002: unknown codes offer the create-product flow.
      return { code: 'NOT_FOUND', suggest_create: true, scanned: code, type: type ?? null };
    }
    return {
      variant: found.variant,
      product: { id: found.product.id, name: found.product.name, status: found.product.status }
    };
  }
}
