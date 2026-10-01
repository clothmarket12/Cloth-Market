import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlansController, SubscriptionsController } from './billing.controller';
import { BillingRepository } from './billing.repository';
import { PlanEntity } from './entities/plan.entity';
import { SubscriptionEntity } from './entities/subscription.entity';
import { InMemoryBillingRepository } from './in-memory-billing.repository';
import { NotificationsModule } from '../notifications/notifications.module';
import { TypeOrmBillingRepository } from './typeorm-billing.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Owns plans and subscriptions (FR-SUB-*). Dunning and suspension jobs land
// with BullMQ (BR-13).
@Module({
  imports: dbEnabled
    ? [TypeOrmModule.forFeature([PlanEntity, SubscriptionEntity]), NotificationsModule]
    : [NotificationsModule],
  controllers: [PlansController, SubscriptionsController],
  providers: dbEnabled
    ? [
        TypeOrmBillingRepository,
        { provide: BillingRepository, useFactory: (r: TypeOrmBillingRepository) => r, inject: [TypeOrmBillingRepository] }
      ]
    : [
        InMemoryBillingRepository,
        { provide: BillingRepository, useClass: InMemoryBillingRepository }
      ],
  exports: [BillingRepository]
})
export class BillingModule {}
