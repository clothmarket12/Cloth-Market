import { Module } from '@nestjs/common';
import { ApiKeysService } from './api-keys.service';
import { ApiKeysController, WebhooksController } from './integrations.controller';
import { WebhooksService } from './webhooks.service';

// Public API credentials and signed webhook delivery (FR-API-001..004, BR-18).
@Module({
  controllers: [ApiKeysController, WebhooksController],
  providers: [ApiKeysService, WebhooksService],
  exports: [WebhooksService]
})
export class IntegrationsModule {}
