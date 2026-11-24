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

// Production must never boot with a weak or fallback secret, or with dev auth enabled (F-01).
export function validateRuntimeEnv(env: NodeJS.ProcessEnv = process.env): void {
  const mode = env.NODE_ENV ?? 'production';
  if (mode !== 'development' && mode !== 'test') {
    const secret = env.JWT_SECRET ?? '';
    if (
      secret.length < 32 ||
      secret === 'dev-secret-change-me' ||
      secret === 'change-me-in-production' ||
      secret === 'change-me-in-production-must-be-at-least-32-bytes' ||
      secret.startsWith('change-me-') ||
      secret.startsWith('dev-secret-')
    ) {
      throw new Error(
        'JWT_SECRET is required and must be at least 32 characters in non-development environments'
      );
    }
    if (env.DEV_AUTH_ENABLED === 'true') {
      throw new Error('DEV_AUTH_ENABLED cannot be enabled when NODE_ENV is not development');
    }
  }
}

validateRuntimeEnv();
const jwtSecret = process.env.JWT_SECRET ?? 'dev-secret-change-me-at-least-32-chars-long';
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
