import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ApiKeysService } from './api-keys.service';
import { ApiKeysController, WebhooksController } from './integrations.controller';
import { WebhooksService } from './webhooks.service';

// Public API credentials and signed webhook delivery (FR-API-001..004, BR-18).
// Webhook delivery flows through the Postgres outbox worker.
@Module({
  imports: [NotificationsModule],
  controllers: [ApiKeysController, WebhooksController],
  providers: [ApiKeysService, WebhooksService],
  exports: [WebhooksService]
})
export class IntegrationsModule {}
