import './load-env';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from './common/audit/audit.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health.controller';
import { RateLimitMiddleware } from './common/http/rate-limit.middleware';
import { TenantMiddleware } from './common/tenant/tenant.middleware';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { CustomersModule } from './modules/customers/customers.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { LoyaltyModule } from './modules/loyalty/loyalty.module';
import { PublicApiModule } from './modules/public-api/public-api.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PosModule } from './modules/pos/pos.module';
import { ReportsModule } from './modules/reports/reports.module';
import { ReturnsModule } from './modules/returns/returns.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { StaffModule } from './modules/staff/staff.module';
import { StorefrontModule } from './modules/storefront/storefront.module';

// Production must never boot with a public fallback secret (H-08).
const jwtSecret = process.env.JWT_SECRET ?? 'dev-secret-change-me';
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required in production');
}
// jsonwebtoken/ms treat bare digits as milliseconds — normalize a numeric
// JWT_EXPIRES_IN to seconds ('900' → '900s').
const rawTtl = process.env.JWT_EXPIRES_IN ?? '12h';
const jwtExpiresIn = (/^\d+$/.test(rawTtl) ? rawTtl + 's' : rawTtl) as unknown as number;

@Module({
  imports: [
    DatabaseModule.forRoot(),
    JwtModule.register({
      global: true,
      secret: jwtSecret,
      signOptions: { algorithm: 'HS256', expiresIn: jwtExpiresIn }
    }),
    AuditModule,
    AuthModule,
    CatalogModule,
    CustomersModule,
    LoyaltyModule,
    IntegrationsModule,
    PublicApiModule,
    PosModule,
    OrdersModule,
    ReportsModule,
    ReturnsModule,
    ShippingModule,
    StorefrontModule,
    StaffModule,
    BillingModule,
    AdminModule,
    NotificationsModule
  ],
  controllers: [HealthController]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Rate limiting runs before tenant resolution (NFR-008, H-07).
    consumer.apply(RateLimitMiddleware).forRoutes('*');
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
