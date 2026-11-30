import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { CatalogModule } from '../catalog/catalog.module';
import { ShippingModule } from '../shipping/shipping.module';
import { AuthModule } from '../auth/auth.module';
import { CustomersModule } from '../customers/customers.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
// AUD-C4-012: AdminCaseService refundDispute dispatches 'order.refunded' via
// WebhooksService, which IntegrationsModule exports.
import { IntegrationsModule } from '../integrations/integrations.module';
import { AdminController, ShopPublicController, ShopSettingsController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminShopService } from './admin-shop.service';
import { AdminPlanService } from './admin-plan.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminCaseService } from './admin-case.service';
import { DunningSchedulerService } from './dunning-scheduler.service';
import { RetentionSchedulerService } from './retention-scheduler.service';

// Platform administration (FR-ADM-001..008). adm-16: orders/customers/loyalty/
// notifications power dispute remedies; none of them import AdminModule, so
// there is no dependency cycle.
@Module({
  imports: [BillingModule, CatalogModule, ShippingModule, AuthModule, OrdersModule, CustomersModule, LoyaltyModule, NotificationsModule, IntegrationsModule],
  controllers: [AdminController, ShopPublicController, ShopSettingsController],
  providers: [AdminService, AdminShopService, AdminPlanService, AdminAuditService, AdminCaseService, DunningSchedulerService, RetentionSchedulerService]
})
export class AdminModule {}
