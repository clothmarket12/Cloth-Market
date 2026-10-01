import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { ShipmentEntity } from './entities/shipment.entity';
import { ShippingZoneEntity } from './entities/shipping-zone.entity';
import { InMemoryShippingRepository } from './in-memory-shipping.repository';
import { FulfillmentController, ShippingController } from './shipping.controller';
import { ShippingRepository } from './shipping.repository';
import { ShippingService } from './shipping.service';
import { TypeOrmShippingRepository } from './typeorm-shipping.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Owns delivery zones, fulfillment, COD reconciliation, pickup (FR-SHP-*).
@Module({
  imports: [
    OrdersModule,
    BillingModule,
    NotificationsModule,
    IntegrationsModule,
    ...(dbEnabled ? [TypeOrmModule.forFeature([ShippingZoneEntity, ShipmentEntity])] : [])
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
