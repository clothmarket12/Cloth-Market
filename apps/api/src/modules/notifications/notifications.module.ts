import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationService } from './notifications.service';
import { OutboxService } from './outbox.service';

// Owns bilingual templates, channels, delivery log (FR-NTF-*). Dev console
// adapters stand in for real providers; delivery is decoupled through the
// Postgres outbox worker (outbox.service.ts, migration 019).
@Module({
  controllers: [NotificationsController],
  providers: [NotificationService, OutboxService],
  exports: [NotificationService, OutboxService]
})
export class NotificationsModule {}
