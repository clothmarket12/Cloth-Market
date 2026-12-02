import { Body, Controller, Get, Headers, HttpCode, HttpException, Inject, Optional, Param, Post, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DIRECT_ORDER_TRANSITIONS } from '@clothmarket/shared';
import { AuditService } from '../../common/audit/audit.service';
import { assertMoneyPathAuthorized } from '../../common/tenant/money-path-auth';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { WebhooksService } from '../integrations/webhooks.service';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersListQueryDto, OrderStatusDto } from './dto/orders.dto';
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
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    // SYS-API-010: PIN elevation for paid-order cancellation.
    @Optional() private readonly pin?: PinService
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
  async list(@Query() query: OrdersListQueryDto) {
    const { status, q, from, to, page, page_size: pageSize } = query;
    const ctx = requireTenant();
    // dash-10: inclusive date filters, YYYY-MM-DD, UTC-anchored calendar days
    // (no shop timezone exists; the repositories anchor boundaries at UTC
    // midnight — review fix: Date.parse alone rolls over impossible dates
    // like 2026-02-31, so components are round-trip validated).
    for (const [name, value] of [['from', from], ['to', to]] as const) {
      if (value === undefined || value === '') continue;
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      let ok = false;
      if (m) {
        const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
        ok =
          dt.getUTCFullYear() === Number(m[1]) &&
          dt.getUTCMonth() === Number(m[2]) - 1 &&
          dt.getUTCDate() === Number(m[3]);
      }
      if (!ok) {
        throw new HttpException(
          { code: 'VALIDATION_ERROR', message: name + ' must be a valid YYYY-MM-DD date' },
          400
        );
      }
    }
    // dash-10: a from-after-to window can never match anything — reject it
    // loudly instead of returning a silently empty list.
    if (from && to && from > to) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'from must not be after to' },
        400
      );
    }
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.orders.listOrders(ctx.tenantId, {
      status,
      q,
      from,
      to,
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
  // APIDB-013: openapi.yaml documents 200; Nest's POST default of 201 breaks strict clients.
  @HttpCode(200)
  async status(
    @Param('orderId') orderId: string,
    @Body() body: OrderStatusDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    const current = await this.orders.findOrder(ctx.tenantId, orderId);
    if (!current) throw new HttpException('Order not found', 404);
    // cs-03: the generic endpoint may only take DIRECT transitions — 'shipped'
    // requires /fulfill (courier + tracking) and 'delivered' requires
    // /cod-delivered (COD reconciliation + commission, C-3). This also
    // closes confirmed/delivered -> returned via /status (returns have their
    // own gated paths) — a deliberate tightening over the old guard.
    const direct = DIRECT_ORDER_TRANSITIONS[current.status] ?? [];
    if (!direct.includes(body.to)) {
      const message =
        body.to === 'shipped'
          ? 'Use POST /orders/:id/fulfill to ship with a courier and tracking number'
          : body.to === 'delivered'
            ? 'Use POST /orders/:id/cod-delivered to record delivery'
            : 'Cannot transition ' + current.status + ' -> ' + body.to + ' via POST /orders/:id/status';
      throw new HttpException({ code: 'INVALID_TRANSITION', message }, 409);
    }
    // SYS-API-010 policy decision: cancelling an order that has collected
    // money is a refund/credit-note mutation and follows the BR-12 money-path
    // model applied to returns/voids — owner/manager (or admin) OR a
    // single-use PIN elevation. Cancelling an UNPAID order (e.g. an unpaid COD
    // pending order) only restores stock and stays available to staff, which
    // is the workflow the generic status endpoint was designed for. PIN is
    // required on a paid cancel: a plain staff/cashier token must not be able
    // to issue a refund.
    if (body.to === 'cancelled' && Math.max(0, current.paidPaisa ?? 0) > 0) {
      await assertMoneyPathAuthorized(this.pin, ctx, elevationToken, {
        field: 'pin',
        action: 'cancel a paid order (refund/credit note)'
      });
    }
    try {
      // Cancellations restore stock atomically (OrdersService); other
      // transitions stay on the repository path.
      // SYS4-XSYS-002: the timeline `by` must be a readable actor label (like
      // the storefront's 'customer'), not a bare user UUID. The role resolves
      // to the label the dashboard renders verbatim; the raw userId stays in
      // the audit record below. Cancels keep the userId because it is also the
      // stock-movement staffId there (a role label would corrupt that ledger).
      const actor = ctx.role && ctx.role !== 'api' ? ctx.role : 'staff';
      const result =
        body.to === 'cancelled'
          ? await this.ordersService.cancel(ctx.tenantId, orderId, body.reason, ctx.userId)
          : {
              order: await this.orders.transition(ctx.tenantId, orderId, body.to, actor, {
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
      // SYS-API-004: 'cancelled' is dispatched by OrdersService.cancel inside
      // the unit of work (AUD-C3-011). Re-dispatching here emitted a second
      // order.cancelled event with a different delivery id, so webhook
      // consumers saw one cancellation twice. The SMS above still applies;
      // the service owns the cancelled event.
      if (notifyMap[order.status] && order.status !== 'cancelled') {
        await this.webhooks.dispatch(ctx.tenantId, 'order.' + order.status, {
          order: order.number,
          tracking_no: order.trackingNo ?? null
        });
      }
      return order;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // AUD-C1-011: map only the known repository codes; rethrow everything else
      // so ProblemFilter emits its redacted generic INTERNAL_ERROR (and logs the
      // stack) rather than echoing an arbitrary internal message in a 500.
      if (message === 'ORDER_NOT_FOUND') throw new HttpException('ORDER_NOT_FOUND', 404);
      if (message === 'INVALID_TRANSITION') throw new HttpException('INVALID_TRANSITION', 409);
      throw err;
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
