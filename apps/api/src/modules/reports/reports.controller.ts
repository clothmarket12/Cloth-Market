import { Controller, Get, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ReportsService } from './reports.service';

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

  @Get('sales')
  async sales(@Query('from') from?: string, @Query('to') to?: string) {
    const ctx = requireTenant();
    return this.reports.sales(ctx.tenantId, from, to);
  }

  @Get('sales/trend')
  async trend(@Query('days') days?: string) {
    const ctx = requireTenant();
    const parsed = Number(days);
    return this.reports.trend(ctx.tenantId, Number.isFinite(parsed) && parsed > 0 && parsed <= 90 ? parsed : 14);
  }
}
