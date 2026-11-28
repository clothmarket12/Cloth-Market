import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { InvoiceEntity } from './entities/invoice.entity';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { PaymentEntity } from './entities/payment.entity';
import { InMemoryOrdersRepository } from './in-memory-orders.repository';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { InvoiceController } from './invoice.controller';
import { OrdersController } from './orders.controller';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';
import { TypeOrmOrdersRepository } from './typeorm-orders.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Owns orders, status transitions (BR-11), invoices (BR-09), credit notes.
@Module({
  imports: dbEnabled
    ? [
        TypeOrmModule.forFeature([OrderEntity, OrderItemEntity, InvoiceEntity, PaymentEntity]),
        NotificationsModule,
        IntegrationsModule,
        CatalogModule,
        CustomersModule,
        LoyaltyModule,
        AuthModule
      ]
    : [NotificationsModule, IntegrationsModule, CatalogModule, CustomersModule, LoyaltyModule, AuthModule],
  controllers: [OrdersController, InvoiceController],
  providers: [
    OrdersService,
    ...(dbEnabled
      ? [
          TypeOrmOrdersRepository,
          { provide: OrdersRepository, useFactory: (r: TypeOrmOrdersRepository) => r, inject: [TypeOrmOrdersRepository] }
        ]
      : [
          InMemoryOrdersRepository,
          { provide: OrdersRepository, useClass: InMemoryOrdersRepository }
        ])
  ],
  exports: [OrdersRepository, OrdersService]
})
export class OrdersModule {}
