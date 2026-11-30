import { Controller, Get, HttpException, Query, Res, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { toPktDateKey } from '@clothmarket/shared';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ReportsExportQueryDto, SalesTrendQueryDto } from './dto/reports.dto';
import { ReportsService } from './reports.service';
import { buildSalesPdfOffloaded, buildStatementsPdfOffloaded } from './pdf-offload';

/** Header-safe filename segment (no quotes/CR/LF/backslash). */
function sanitizeSegment(segment: string): string {
  const clean = segment.replace(/[^\w.-]/g, '_');
  return (clean.length > 0 ? clean : 'report').slice(0, 80);
}

@Controller('dashboard')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('kpis')
  async kpis(@Query('from') from?: string, @Query('to') to?: string) {
    const ctx = requireTenant();
    return this.reports.kpis(ctx.tenantId, from, to);
  }
}

@Controller('reports')
export class SalesReportController {
  constructor(private readonly reports: ReportsService) {}

  // FR-RPT-002 / E13: sales report — JSON by default, CSV/PDF via ?format=.
  // PERF-003/PERF-020: the CSV branch streams (keyset pages -> Readable) and
  // the PDF branch builds in a worker thread; a page failure mid-stream dies
  // with a truncated CSV (headers already sent) — acceptable for an export.
  @Get('sales')
  async sales(
    @Query() query: ReportsExportQueryDto,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
    const { from, to, format: formatRaw } = query;
    const ctx = requireTenant();
    const format = formatRaw === undefined ? 'json' : formatRaw;
    if (typeof format !== 'string' || !['json', 'csv', 'pdf'].includes(format.trim())) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'format must be "json", "csv" or "pdf"' },
        400
      );
    }
    const normalized = format.trim();
    if (normalized === 'json') {
      return this.reports.sales(ctx.tenantId, from, to);
    }
    if (normalized === 'csv') {
      const { lines, fromDate, toDate } = await this.reports.salesCsvStream(ctx.tenantId, from, to);
      const fromKey = toPktDateKey(fromDate);
      const toKey = toPktDateKey(toDate);
      const stem = `sales-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
      res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res?.setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`);
      return new StreamableFile(Readable.from(lines));
    }
    const { rows, fromDate, toDate } = await this.reports.salesExport(ctx.tenantId, from, to);
    const fromKey = toPktDateKey(fromDate);
    const toKey = toPktDateKey(toDate);
    const stem = `sales-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
    const pdf = await buildSalesPdfOffloaded(rows, fromKey, toKey);
    res?.setHeader('Content-Type', 'application/pdf');
    res?.setHeader('Content-Length', String(pdf.length));
    res?.setHeader('Content-Disposition', `attachment; filename="${stem}.pdf"`);
    return new StreamableFile(pdf);
  }

  @Get('sales/trend')
  async trend(@Query() query: SalesTrendQueryDto) {
    const ctx = requireTenant();
    const parsed = Number(query.days);
    return this.reports.trend(ctx.tenantId, Number.isFinite(parsed) && parsed > 0 && parsed <= 90 ? parsed : 14);
  }

  // FR-RPT-003 / E9: per-order payment statements — JSON by default, CSV/PDF via ?format=.
  @Get('statements')
  async statements(
    @Query() query: ReportsExportQueryDto,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
    const { from, to, format: formatRaw } = query;
    const ctx = requireTenant();
    const format = formatRaw === undefined ? 'json' : formatRaw;
    if (typeof format !== 'string' || !['json', 'csv', 'pdf'].includes(format.trim())) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'format must be "json", "csv" or "pdf"' },
        400
      );
    }
    const normalized = format.trim();
    if (normalized === 'json') {
      return this.reports.statements(ctx.tenantId, from, to);
    }
    if (normalized === 'csv') {
      const { lines, fromDate, toDate } = await this.reports.statementsCsvStream(ctx.tenantId, from, to);
      const fromKey = toPktDateKey(fromDate);
      const toKey = toPktDateKey(toDate);
      const stem = `statements-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
      res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res?.setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`);
      return new StreamableFile(Readable.from(lines));
    }
    const { rows, fromDate, toDate } = await this.reports.statementsExport(ctx.tenantId, from, to);
    const fromKey = toPktDateKey(fromDate);
    const toKey = toPktDateKey(toDate);
    const stem = `statements-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
    const pdf = await buildStatementsPdfOffloaded(rows, fromKey, toKey);
    res?.setHeader('Content-Type', 'application/pdf');
    res?.setHeader('Content-Length', String(pdf.length));
    res?.setHeader('Content-Disposition', `attachment; filename="${stem}.pdf"`);
    return new StreamableFile(pdf);
  }

  // E8 / FR-SHP-004: COD reconciliation report — JSON by default, CSV via ?format=csv.
  @Get('cod')
  async cod(
    @Query() query: ReportsExportQueryDto,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
    const { from, to, format: formatRaw } = query;
    const ctx = requireTenant();
    const format = formatRaw === undefined ? 'json' : String(formatRaw).trim();
    if (!['json', 'csv'].includes(format)) {
      throw new HttpException({ code: 'VALIDATION_ERROR', message: 'format must be "json" or "csv"' }, 400);
    }
    if (format === 'json') {
      return this.reports.codReport(ctx.tenantId, from, to);
    }
    const { lines } = await this.reports.codCsvStream(ctx.tenantId, from, to);
    res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res?.setHeader('Content-Disposition', 'attachment; filename="cod-reconciliation.csv"');
    return new StreamableFile(Readable.from(lines));
  }
}
