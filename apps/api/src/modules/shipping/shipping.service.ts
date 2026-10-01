import { HttpException, Injectable } from '@nestjs/common';
import { BillingRepository } from '../billing/billing.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository } from '../orders/orders.repository';
import { ShippingRepository } from './shipping.repository';

@Injectable()
export class ShippingService {
  constructor(
    private readonly shipping: ShippingRepository,
    private readonly orders: OrdersRepository,
    private readonly billing: BillingRepository,
    private readonly notifications: NotificationService,
    private readonly webhooks: WebhooksService
  ) {}

  private mapError(err: unknown): HttpException {
    const message = err instanceof Error ? err.message : String(err);
    const status = message === 'ORDER_NOT_FOUND' ? 404 : message === 'INVALID_TRANSITION' ? 409 : message === 'SHIPMENT_NOT_FOUND' ? 404 : 500;
    return new HttpException(message, status);
  }

  // FR-SHP-002: fulfill with manual tracking (courier API lands in P2).
  async fulfill(tenantId: string, orderId: string, courier: string, trackingNo: string, by: string): Promise<unknown> {
    let order;
    try {
      order = await this.orders.transition(tenantId, orderId, 'shipped', by, { trackingNo });
    } catch (err) {
      throw this.mapError(err);
    }
    const shipment = await this.shipping.createShipment(tenantId, orderId, courier, trackingNo);
    const phone = order.customerSnapshot?.phone;
    if (phone) {
      await this.notifications.send({
        tenantId,
        channel: 'sms',
        template: 'order_shipped',
        recipient: phone,
        payload: { order: order.number, tracking: trackingNo }
      });
    }
    await this.webhooks.dispatch(tenantId, 'order.shipped', {
      order: order.number,
      tracking_no: trackingNo
    });
    return { order, shipment };
  }

  // FR-SHP-003: mark delivered + COD reconciliation + BR-16 commission.
  async codDelivered(tenantId: string, orderId: string, codAmountPaisa: number, by: string): Promise<unknown> {
    const existing = await this.orders.findOrder(tenantId, orderId);
    if (!existing) throw new HttpException('ORDER_NOT_FOUND', 404);
    // C-3: only COD orders may be reconciled through this path — otherwise a
    // prepaid order's recorded payment would be overwritten by the body value.
    if (!existing.codFlag) {
      throw new HttpException(
        { code: 'NOT_COD_ORDER', message: 'Only COD orders can be recorded via cod-delivered' },
        400
      );
    }
    // M-20: the collected COD amount can never exceed the order total.
    if (codAmountPaisa > existing.totalPaisa) {
      throw new HttpException({ code: 'COD_EXCEEDS_TOTAL', message: 'Collected amount exceeds the order total' }, 400);
    }
    let shipment;
    try {
      shipment = await this.shipping.markDelivered(tenantId, orderId, codAmountPaisa);
    } catch (err) {
      throw this.mapError(err);
    }
    let order;
    try {
      order = await this.orders.transition(tenantId, orderId, 'delivered', by, {});
    } catch (err) {
      throw this.mapError(err);
    }
    // M-20: record what was actually collected on the order.
    const paid = await this.orders.setPaidPaisa(tenantId, orderId, codAmountPaisa);
    if (paid) order = paid;

    // BR-16: commission is computed on delivered ONLINE orders.
    if (order.source !== 'pos') {
      const sub = await this.billing.getSubscription(tenantId);
      const plans = await this.billing.listPlans();
      const plan = plans.find((p) => p.id === sub?.planId);
      const commissionPaisa = Math.round((order.totalPaisa * (plan?.commissionBps ?? 0)) / 10000);
      const updated = await this.orders.setCommission(tenantId, orderId, commissionPaisa);
      if (updated) order.commissionPaisa = updated.commissionPaisa;
    }

    const phone = order.customerSnapshot?.phone;
    if (phone) {
      await this.notifications.send({
        tenantId,
        channel: 'sms',
        template: 'order_delivered',
        recipient: phone,
        payload: { order: order.number, shop: 'Demo Clothing Store' }
      });
    }
    await this.webhooks.dispatch(tenantId, 'order.delivered', {
      order: order.number,
      cod_paisa: codAmountPaisa,
      commission_paisa: order.commissionPaisa ?? null
    });
    return { order, shipment };
  }

  // FR-SHP-004: pickup OTP.
  async pickup(tenantId: string, orderId: string): Promise<{ code: string }> {
    const order = await this.orders.findOrder(tenantId, orderId);
    if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);
    const code = await this.shipping.issuePickupCode(tenantId, orderId);
    return { code };
  }
}
