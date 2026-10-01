import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationService } from './notifications.service';

// Owns bilingual templates, channels, delivery log (FR-NTF-*). Dev console
// adapters stand in for real providers; production moves dispatch to
// outbox_events + BullMQ workers (Architecture.md section 4).
@Module({
  controllers: [NotificationsController],
  providers: [NotificationService],
  exports: [NotificationService]
})
export class NotificationsModule {}
