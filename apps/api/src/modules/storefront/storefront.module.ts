import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { ShippingModule } from '../shipping/shipping.module';
import { MarketplaceController } from './marketplace.controller';
import { StorefrontController } from './storefront.controller';
import { StorefrontService } from './storefront.service';

// Public customer-facing API (FR-STF-001..006). No tenant middleware: the
// tenant is resolved from the slug.
@Module({
  imports: [
    CatalogModule,
    OrdersModule,
    ShippingModule,
    CustomersModule,
    LoyaltyModule,
    AuthModule,
    NotificationsModule,
    IntegrationsModule
  ],
  controllers: [StorefrontController, MarketplaceController],
  providers: [StorefrontService]
})
export class StorefrontModule {}
