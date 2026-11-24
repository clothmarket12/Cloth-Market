import { Controller, Get, HttpException, Param, Post, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { NotificationService } from './notifications.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  // E12: existing inbox list, now with ?unread=true|false&limit=N filters and
  // per-record readAt/createdAt. The array shape stays backward compatible.
  @Get()
  async list(@Query('unread') unread?: string, @Query('limit') limit?: string) {
    const ctx = requireTenant();
    const opts: { unread?: boolean; limit?: number } = {};
    if (unread !== undefined) {
      if (unread !== 'true' && unread !== 'false') {
        throw new HttpException({ code: 'INVALID_UNREAD', message: 'unread must be "true" or "false"' }, 400);
      }
      opts.unread = unread === 'true';
    }
    if (limit !== undefined) {
      const n = Number(limit);
      if (!Number.isInteger(n) || n < 1) {
        throw new HttpException({ code: 'INVALID_LIMIT', message: 'limit must be a positive integer' }, 400);
      }
      opts.limit = Math.min(n, 100);
    }
    return this.notifications.list(ctx.tenantId, opts);
  }

  @Get('unread-count')
  async unreadCount() {
    const ctx = requireTenant();
    return this.notifications.unreadCount(ctx.tenantId);
  }

  @Post('read-all')
  async markAllRead() {
    const ctx = requireTenant();
    return this.notifications.markAllRead(ctx.tenantId);
  }

  // E12: idempotent single-read. 404 when the id is not this tenant's
  // notification (malformed ids can never match, so they 404 too).
  @Post(':id/read')
  async markRead(@Param('id') id: string) {
    const ctx = requireTenant();
    if (!UUID_RE.test(id)) {
      throw new HttpException({ code: 'NOTIFICATION_NOT_FOUND', message: 'Notification not found' }, 404);
    }
    const result = await this.notifications.markRead(ctx.tenantId, id);
    if (!result) {
      throw new HttpException({ code: 'NOTIFICATION_NOT_FOUND', message: 'Notification not found' }, 404);
    }
    return result;
  }
}
