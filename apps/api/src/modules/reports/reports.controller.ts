import { Controller, Get, HttpException, Query, Res, StreamableFile } from '@nestjs/common';
import { toPktDateKey } from '@clothmarket/shared';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ReportsService } from './reports.service';
import { buildCsv, buildSalesCsv, buildSalesPdf, buildStatementsCsv, buildStatementsPdf } from './sales-export';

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

  @Get('kpis')
  async kpis(@Query('from') from?: string, @Query('to') to?: string) {
    const ctx = requireTenant();
    return this.reports.kpis(ctx.tenantId, from, to);
  }

  // FR-RPT-002 / E13: sales report — JSON by default, CSV/PDF via ?format=.
  @Get('sales')
  async sales(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('format') formatRaw?: string,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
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
    const { rows, fromDate, toDate } = await this.reports.salesExport(ctx.tenantId, from, to);
    const fromKey = toPktDateKey(fromDate);
    const toKey = toPktDateKey(toDate);
    const stem = `sales-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
    if (normalized === 'csv') {
      res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res?.setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`);
      return buildSalesCsv(rows);
    }
    const pdf = buildSalesPdf(rows, fromKey, toKey);
    res?.setHeader('Content-Type', 'application/pdf');
    res?.setHeader('Content-Length', String(pdf.length));
    res?.setHeader('Content-Disposition', `attachment; filename="${stem}.pdf"`);
    return new StreamableFile(pdf);
  }

  @Get('sales/trend')
  async trend(@Query('days') days?: string) {
    const ctx = requireTenant();
    const parsed = Number(days);
    return this.reports.trend(ctx.tenantId, Number.isFinite(parsed) && parsed > 0 && parsed <= 90 ? parsed : 14);
  }

  // FR-RPT-003 / E9: per-order payment statements — JSON by default, CSV/PDF via ?format=.
  @Get('statements')
  async statements(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('format') formatRaw?: string,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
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
    const { rows, fromDate, toDate } = await this.reports.statementsExport(ctx.tenantId, from, to);
    const fromKey = toPktDateKey(fromDate);
    const toKey = toPktDateKey(toDate);
    const stem = `statements-${sanitizeSegment(fromKey)}-${sanitizeSegment(toKey)}`;
    if (normalized === 'csv') {
      res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res?.setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`);
      return buildStatementsCsv(rows);
    }
    const pdf = buildStatementsPdf(rows, fromKey, toKey);
    res?.setHeader('Content-Type', 'application/pdf');
    res?.setHeader('Content-Length', String(pdf.length));
    res?.setHeader('Content-Disposition', `attachment; filename="${stem}.pdf"`);
    return new StreamableFile(pdf);
  }

  // E8 / FR-SHP-004: COD reconciliation report — JSON by default, CSV via ?format=csv.
  @Get('cod')
  async cod(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('format') formatRaw?: string,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
    const ctx = requireTenant();
    const format = formatRaw === undefined ? 'json' : String(formatRaw).trim();
    if (!['json', 'csv'].includes(format)) {
      throw new HttpException({ code: 'VALIDATION_ERROR', message: 'format must be "json" or "csv"' }, 400);
    }
    const { data, totals } = await this.reports.codReport(ctx.tenantId, from, to);
    if (format === 'json') {
      return { data, totals };
    }
    const columns = [
      { key: 'order_number', label: 'order_number' },
      { key: 'source', label: 'source' },
      { key: 'date', label: 'date' },
      { key: 'total_paisa', label: 'total_paisa' },
      { key: 'collected_paisa', label: 'collected_paisa' },
      { key: 'outstanding_paisa', label: 'outstanding_paisa' },
      { key: 'status', label: 'status' }
    ];
    const body =
      buildCsv(columns, data as unknown as Record<string, string | number>[]) +
      `TOTALS,,,${totals.total_paisa},${totals.collected_paisa},${totals.outstanding_paisa},\r\n`;
    res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res?.setHeader('Content-Disposition', 'attachment; filename="cod-reconciliation.csv"');
    return body;
  }
}
