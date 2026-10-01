import { Controller, Get } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { NotificationService } from './notifications.service';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  async list() {
    const ctx = requireTenant();
    return this.notifications.list(ctx.tenantId);
  }
}
