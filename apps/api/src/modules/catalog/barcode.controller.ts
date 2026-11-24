import { Controller, Get, HttpException, Param, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CatalogRepository } from './catalog.repository';

@Controller('barcodes')
export class BarcodeController {
  constructor(private readonly repo: CatalogRepository) {}

  @Get('lookup')
  async lookup(@Query('code') code?: string, @Query('type') type?: string) {
    const ctx = requireTenant();
    if (!code) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'code query param is required', suggest_create: false },
        400
      );
    }
    const found = await this.repo.findVariantByCode(ctx.tenantId, code);
    if (!found) {
      // FR-BAR-002 / F-70: return 404 Not Found with suggest_create metadata so clients
      // handle unknown barcodes via standard HTTP error handling.
      throw new HttpException(
        { code: 'NOT_FOUND', message: 'Barcode not found', suggest_create: true, scanned: code, type: type ?? null },
        404
      );
    }
    return {
      variant: found.variant,
      product: found.product
    };
  }

  @Get(':code')
  async lookupByParam(@Param('code') code: string) {
    return this.lookup(code);
  }
}
