import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards
} from '@nestjs/common';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CatalogRepository } from './catalog.repository';
import { LabelData, LabelService } from './label.service';

const MAX_SINGLE_COUNT = 10;
const MAX_BATCH_CODES = 50;

function badRequest(code: string, message: string): never {
  throw new HttpException({ code, message }, 400);
}

function labelUnknown(code: string): never {
  throw new HttpException(
    {
      code: 'LABEL_UNKNOWN_CODE',
      message: 'No variant matches this SKU or barcode',
      detail: code
    },
    404
  );
}

/** Header-safe filename segment (no quotes/CR/LF/backslash). */
function sanitizeFilename(segment: string): string {
  const clean = segment.replace(/[^\w.-]/g, '_');
  return (clean.length > 0 ? clean : 'label').slice(0, 80);
}

// FR-BAR-005/006: Code 128 label printing. Every lookup is tenant-scoped via
// requireTenant() + the repository (RLS already applies in the DB path).
@Controller('labels')
export class LabelsController {
  constructor(
    private readonly repo: CatalogRepository,
    private readonly labels: LabelService
  ) {}

  @Get(':code')
  async single(
    @Param('code') code: string,
    @Query('count') countRaw: string | undefined,
    @Query('format') formatRaw: string | undefined,
    @Res({ passthrough: true }) res: any
  ): Promise<string | StreamableFile> {
    const ctx = requireTenant();
    const format = this.parseFormat(formatRaw);
    const count = this.parseCount(countRaw);
    const found = await this.repo.findVariantByCode(ctx.tenantId, code);
    if (!found) labelUnknown(code);
    const data = this.labels.toLabelData(found.product.name, found.variant.sku, found.variant.barcode, found.variant.pricePaisa);
    if (format === 'svg') {
      const body = count === 1 ? this.labels.generateLabelSvg(data) : this.labels.stackLabelsSvg(Array.from({ length: count }, () => data));
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      return body;
    }
    const pdf = this.labels.generatePdf(Array.from({ length: count }, () => data));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', `attachment; filename="label-${sanitizeFilename(code)}.pdf"`);
    return new StreamableFile(pdf);
  }

  @Post('batch')
  @UseGuards(OwnerGuard)
  @HttpCode(200)
  async batch(
    @Body() body: { codes?: unknown; format?: unknown },
    @Res({ passthrough: true }) res: any
  ): Promise<string | StreamableFile> {
    const ctx = requireTenant();
    const format = this.parseFormat(typeof body?.format === 'string' ? body.format : undefined);
    const codes = body?.codes;
    if (!Array.isArray(codes) || codes.length === 0) {
      badRequest('VALIDATION_ERROR', 'codes must be a non-empty array of SKUs or barcodes');
    }
    if (codes.length > MAX_BATCH_CODES) {
      badRequest('LABEL_BATCH_TOO_LARGE', `Batch is limited to ${MAX_BATCH_CODES} codes`);
    }
    const resolved: LabelData[] = [];
    for (const raw of codes) {
      if (typeof raw !== 'string' || raw.length === 0) {
        badRequest('VALIDATION_ERROR', 'each code must be a non-empty string');
      }
      const found = await this.repo.findVariantByCode(ctx.tenantId, raw);
      if (!found) labelUnknown(raw); // first unknown code wins (404)
      resolved.push(this.labels.toLabelData(found.product.name, found.variant.sku, found.variant.barcode, found.variant.pricePaisa));
    }
    if (format === 'svg') {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      return this.labels.stackLabelsSvg(resolved);
    }
    const pdf = this.labels.generatePdf(resolved);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', 'attachment; filename="labels.pdf"');
    return new StreamableFile(pdf);
  }

  private parseFormat(raw?: string): 'pdf' | 'svg' {
    if (raw === undefined) return 'pdf';
    if (raw === 'pdf' || raw === 'svg') return raw;
    badRequest('VALIDATION_ERROR', 'format must be "pdf" or "svg"');
  }

  private parseCount(raw?: string): number {
    if (raw === undefined) return 1;
    if (!/^\d{1,2}$/.test(raw)) {
      badRequest('VALIDATION_ERROR', 'count must be an integer between 1 and ' + MAX_SINGLE_COUNT);
    }
    const n = Number(raw);
    if (n < 1 || n > MAX_SINGLE_COUNT) {
      badRequest('VALIDATION_ERROR', 'count must be an integer between 1 and ' + MAX_SINGLE_COUNT);
    }
    return n;
  }
}
