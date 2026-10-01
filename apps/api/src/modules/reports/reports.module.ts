import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { OrdersModule } from '../orders/orders.module';
import { ReportsController, SalesReportController } from './reports.controller';
import { ReportsService } from './reports.service';

// Shop analytics (FR-RPT-001/002).
@Module({
  imports: [CatalogModule, OrdersModule],
  controllers: [ReportsController, SalesReportController],
  providers: [ReportsService]
})
export class ReportsModule {}
