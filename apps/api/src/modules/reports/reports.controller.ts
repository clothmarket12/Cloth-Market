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

  @Get('sales')
  async sales(@Query('from') from?: string, @Query('to') to?: string) {
    const ctx = requireTenant();
    return this.reports.sales(ctx.tenantId, from, to);
  }
}
