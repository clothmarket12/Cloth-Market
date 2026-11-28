import { Module } from '@nestjs/common';
import { CustomersModule } from '../../modules/customers/customers.module';
import { IntegrationsModule } from '../../modules/integrations/integrations.module';
import { LoyaltyModule } from '../../modules/loyalty/loyalty.module';
import { OrdersModule } from '../../modules/orders/orders.module';
import { RefundAccountingService } from './refund-accounting.service';

// ARCH-014: one refund accounting domain service shared by online returns
// (ReturnsService) and POS returns (PosService).
@Module({
  imports: [OrdersModule, CustomersModule, LoyaltyModule, IntegrationsModule],
  providers: [RefundAccountingService],
  exports: [RefundAccountingService]
})
export class RefundAccountingModule {}
