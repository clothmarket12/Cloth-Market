import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

// Owns carts and the checkout transaction (FR-POS-*, BR-04/05/09/10, NFR-013).
@Module({
  imports: [AuthModule, CatalogModule, OrdersModule, NotificationsModule, CustomersModule, LoyaltyModule, IntegrationsModule],
  controllers: [PosController],
  providers: [PosService]
})
export class PosModule {}
