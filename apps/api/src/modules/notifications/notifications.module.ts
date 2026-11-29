import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationService } from './notifications.service';
import { OutboxService } from './outbox.service';
import { SmsGatewayService } from './sms-gateway.service';
import { NotificationsRetentionSchedulerService } from './notifications-retention-scheduler.service';

// Owns bilingual templates, channels, delivery log (FR-NTF-*). Delivery is
// decoupled through the Postgres outbox worker (outbox.service.ts, migration
// 019); SMS goes through the shared SmsGatewayService adapter (SEC-011).
@Module({
  controllers: [NotificationsController],
  providers: [NotificationService, OutboxService, SmsGatewayService, NotificationsRetentionSchedulerService],
  exports: [NotificationService, OutboxService, SmsGatewayService]
})
export class NotificationsModule {}
