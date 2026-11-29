import { Module } from '@nestjs/common';
import { RefundAccountingModule } from '../../common/refunds/refund-accounting.module';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { CartPrunerService } from './cart-pruner.service';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

// Owns carts and the checkout transaction (FR-POS-*, BR-04/05/09/10, NFR-013).
@Module({
  imports: [AuthModule, CatalogModule, OrdersModule, NotificationsModule, CustomersModule, LoyaltyModule, IntegrationsModule, RefundAccountingModule],
  controllers: [PosController],
  providers: [PosService, CartPrunerService]
})
export class PosModule {}
