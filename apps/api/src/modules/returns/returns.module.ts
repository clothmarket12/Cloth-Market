import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';

// FR-ORD-008: customer returns portal (tenant side).
@Module({
  imports: [AuthModule, CatalogModule, CustomersModule, LoyaltyModule, OrdersModule, AuditModule, NotificationsModule],
  controllers: [ReturnsController],
  providers: [ReturnsService]
})
export class ReturnsModule {}
