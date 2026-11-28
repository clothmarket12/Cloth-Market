import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { CatalogModule } from '../catalog/catalog.module';
import { ShippingModule } from '../shipping/shipping.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminController, ShopPublicController, ShopSettingsController } from './admin.controller';
import { AdminService } from './admin.service';
import { DunningSchedulerService } from './dunning-scheduler.service';

// Platform administration (FR-ADM-001..008).
@Module({
  imports: [BillingModule, CatalogModule, ShippingModule, AuthModule, NotificationsModule],
  controllers: [AdminController, ShopPublicController, ShopSettingsController],
  providers: [AdminService, DunningSchedulerService]
})
export class AdminModule {}
