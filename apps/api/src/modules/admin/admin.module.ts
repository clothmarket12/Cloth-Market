import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AdminController, ShopPublicController, ShopSettingsController } from './admin.controller';
import { AdminService } from './admin.service';

// Platform administration (FR-ADM-001..008).
@Module({
  imports: [BillingModule],
  controllers: [AdminController, ShopPublicController, ShopSettingsController],
  providers: [AdminService]
})
export class AdminModule {}
