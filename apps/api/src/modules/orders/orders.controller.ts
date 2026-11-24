import { Body, Controller, Get, HttpException, Inject, Optional, Param, Post, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { WebhooksService } from '../integrations/webhooks.service';
import { NotificationService } from '../notifications/notifications.service';
import { OrderStatusDto } from './dto/orders.dto';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';

@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly webhooks: WebhooksService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private async resolveShopName(tenantId: string): Promise<string> {
    if (!this.dataSource?.isInitialized) return 'ClothMarket Shop';
    try {
      const rows: { name: string }[] = await this.dataSource.query(
        'SELECT name FROM tenants WHERE id = $1 LIMIT 1',
        [tenantId]
      );
      return rows[0]?.name || 'ClothMarket Shop';
    } catch {
      return 'ClothMarket Shop';
    }
  }

  @Get()
  async list(
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.orders.listOrders(ctx.tenantId, {
      status,
      q,
      page: p,
      pageSize: size
    });
    return { data: result.data, meta: { page: p, page_size: size, total: result.total } };
  }

  @Get(':orderId')
  async get(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    const order = await this.orders.findOrder(ctx.tenantId, orderId);
    if (!order) throw new HttpException('Order not found', 404);
    return order;
  }

  @Post(':orderId/status')
  async status(@Param('orderId') orderId: string, @Body() body: OrderStatusDto) {
    const ctx = requireTenant();
    // C-3: delivery MUST go through cod-delivered so COD reconciliation and
    // commission run — the generic transition bypassed both.
    if (body.to === 'delivered') {
      throw new HttpException(
        { code: 'INVALID_TRANSITION', message: 'Use POST /orders/:id/cod-delivered to record delivery' },
        409
      );
    }
    try {
      // Cancellations restore stock atomically (OrdersService); other
      // transitions stay on the repository path.
      const result =
        body.to === 'cancelled'
          ? await this.ordersService.cancel(ctx.tenantId, orderId, body.reason, ctx.userId)
          : {
              order: await this.orders.transition(ctx.tenantId, orderId, body.to, ctx.userId, {
                trackingNo: body.tracking_no,
                reason: body.reason
              })
            };
      const order = result.order;
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'order.status',
        resource: 'order/' + orderId,
        reason: body.reason,
        after:
          body.to === 'cancelled'
            ? { status: order.status, restored_items: (result as { restoredItems?: number }).restoredItems ?? 0 }
            : { status: order.status }
      });
      const phone = order.customerSnapshot?.phone;
      const notifyMap: Record<string, string> = {
        shipped: 'order_shipped',
        delivered: 'order_delivered',
        cancelled: 'order_cancelled'
      };
      if (phone && notifyMap[order.status]) {
        const shopName = await this.resolveShopName(ctx.tenantId);
        await this.notifications.send({
          tenantId: ctx.tenantId,
          channel: 'sms',
          template: notifyMap[order.status],
          recipient: phone,
          payload: { order: order.number, tracking: order.trackingNo ?? '—', shop: shopName }
        });
      }
      if (notifyMap[order.status]) {
        await this.webhooks.dispatch(ctx.tenantId, 'order.' + order.status, {
          order: order.number,
          tracking_no: order.trackingNo ?? null
        });
      }
      return order;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message === 'ORDER_NOT_FOUND' ? 404 : message === 'INVALID_TRANSITION' ? 409 : 500;
      throw new HttpException(message, status);
    }
  }

  @Get(':orderId/invoice')
  async invoice(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    const order = await this.orders.findOrder(ctx.tenantId, orderId);
    if (!order) throw new HttpException('Order not found', 404);
    const invoice = await this.orders.findInvoiceByOrder(ctx.tenantId, orderId);
    if (!invoice) throw new HttpException('Invoice not found', 404);
    return invoice;
  }
}
