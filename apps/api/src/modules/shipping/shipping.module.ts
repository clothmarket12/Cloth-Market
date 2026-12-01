import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { CustomersModule } from '../customers/customers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { CourierProviderEntity } from './entities/courier-provider.entity';
import { ShipmentEntity } from './entities/shipment.entity';
import { ShippingZoneEntity } from './entities/shipping-zone.entity';
import { InMemoryShippingRepository } from './in-memory-shipping.repository';
import { FulfillmentController, ShippingController } from './shipping.controller';
import { ShippingRepository } from './shipping.repository';
import { ShippingService } from './shipping.service';
import { TypeOrmShippingRepository } from './typeorm-shipping.repository';

const dbEnabled = !!process.env.DATABASE_URL;

@Module({
  imports: [
    OrdersModule,
    BillingModule,
    CustomersModule,
    LoyaltyModule,
    NotificationsModule,
    IntegrationsModule,
    // SYS2-SEC-002: PinService for the shared money-path gate (COD recording).
    AuthModule,
    ...(dbEnabled ? [TypeOrmModule.forFeature([ShippingZoneEntity, ShipmentEntity, CourierProviderEntity])] : [])
  ],
  controllers: [ShippingController, FulfillmentController],
  providers: [
    ShippingService,
    ...(dbEnabled
      ? [TypeOrmShippingRepository, { provide: ShippingRepository, useFactory: (r: TypeOrmShippingRepository) => r, inject: [TypeOrmShippingRepository] }]
      : [InMemoryShippingRepository, { provide: ShippingRepository, useClass: InMemoryShippingRepository }])
  ],
  exports: [ShippingRepository]
})
export class ShippingModule {}
