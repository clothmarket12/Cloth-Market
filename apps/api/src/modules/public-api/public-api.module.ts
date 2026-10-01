import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { OrdersModule } from '../orders/orders.module';
import { PublicApiController } from './public-api.controller';

@Module({
  imports: [CatalogModule, OrdersModule],
  controllers: [PublicApiController]
})
export class PublicApiModule {}
