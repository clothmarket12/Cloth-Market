import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UnitOfWork } from '../../database/unit-of-work';
import { BillingRepository } from '../billing/billing.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { EARN_DIVISOR_PAISA, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository, TRANSITIONS } from '../orders/orders.repository';
import { ShippingRepository } from './shipping.repository';

@Injectable()
export class ShippingService {
  constructor(
    private readonly shipping: ShippingRepository,
    private readonly orders: OrdersRepository,
    private readonly billing: BillingRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly notifications: NotificationService,
    private readonly webhooks: WebhooksService,
    private readonly uow: UnitOfWork,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() private readonly customers?: CustomerRepository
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

  private mapError(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    const message = err instanceof Error ? err.message : String(err);
    const status =
      message === 'ORDER_NOT_FOUND'
        ? 404
        : message === 'INVALID_TRANSITION'
          ? 409
          : message === 'SHIPMENT_NOT_FOUND'
            ? 404
            : 500;
    return new HttpException(message, status);
  }

  // PR4-02 / P5-B06: Courier gateway booking with AbortSignal.timeout(5000), structured logging, and fallback
  async bookCourier(params: {
    tenantId: string;
    orderId: string;
    courier: string;
    trackingNo?: string;
  }): Promise<{ booked: boolean; courierTrackingNo: string; gateway: string }> {
    const courierGatewayUrl = process.env.COURIER_GATEWAY_URL;
    const startedAt = Date.now();

    if (courierGatewayUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(courierGatewayUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(5000)
        });

        if (!res.ok) {
          const isTransient = res.status >= 500 || res.status === 429;
          this.logCourierError({
            gateway: params.courier || 'courier_gateway',
            orderId: params.orderId,
            status: res.status,
            durationMs: Date.now() - startedAt,
            transient: isTransient,
            error: `Courier API HTTP ${res.status}: ${res.statusText}`
          });
        } else {
          const data = (await res.json()) as { trackingNo?: string };
          return {
            booked: true,
            courierTrackingNo: data.trackingNo || params.trackingNo || 'CM-TRK-' + Date.now(),
            gateway: params.courier
          };
        }
      } catch (err: any) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.logCourierError({
          gateway: params.courier || 'courier_gateway',
          orderId: params.orderId,
          durationMs: Date.now() - startedAt,
          transient: true,
          error: isTimeout ? 'Courier booking timed out after 5000ms' : (err?.message || String(err))
        });
      }
    }

    // Resilient fallback to manual tracking number
    return {
      booked: false,
      courierTrackingNo: params.trackingNo || 'TRK-' + Date.now(),
      gateway: 'manual_fallback'
    };
  }

  // PR4-02 / P5-B06: Courier tracking query with AbortSignal.timeout(5000) boundary
  async trackShipment(trackingNo: string, courier = 'default'): Promise<{
    trackingNo: string;
    courier: string;
    status: string;
    events: Array<{ timestamp: string; status: string; location: string }>;
  }> {
    const courierGatewayUrl = process.env.COURIER_TRACKING_URL;
    const startedAt = Date.now();

    if (courierGatewayUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${courierGatewayUrl}?tracking_no=${encodeURIComponent(trackingNo)}`, {
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
          return (await res.json()) as any;
        }
      } catch (err: any) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.logCourierError({
          gateway: courier,
          orderId: trackingNo,
          durationMs: Date.now() - startedAt,
          transient: true,
          error: isTimeout ? 'Courier tracking timed out after 5000ms' : (err?.message || String(err))
        });
      }
    }

    return {
      trackingNo,
      courier,
      status: 'in_transit',
      events: [
        {
          timestamp: new Date().toISOString(),
          status: 'Shipment handed over to courier',
          location: 'Hub'
        }
      ]
    };
  }

  private logCourierError(details: {
    gateway: string;
    orderId: string;
    status?: number;
    durationMs: number;
    transient: boolean;
    error: string;
  }): void {
    console.error(
      JSON.stringify({
        level: 'warn',
        type: 'COURIER_GATEWAY_BOUNDARY_ERROR',
        timestamp: new Date().toISOString(),
        ...details
      })
    );
  }

  // FR-SHP-002 / F-24 / PR4-02 / F-053: Validate order state before booking external courier,
  // then persist transition and shipment atomically inside UnitOfWork.
  async fulfill(tenantId: string, orderId: string, courier: string, trackingNo: string, by: string): Promise<unknown> {
    try {
      const precheck = await this.orders.findOrder(tenantId, orderId);
      if (!precheck) throw new HttpException('ORDER_NOT_FOUND', 404);
      const allowed = TRANSITIONS[precheck.status] ?? [];
      if (!allowed.includes('shipped')) {
        throw new HttpException('INVALID_TRANSITION', 409);
      }

      let effectiveTrackingNo = trackingNo;
      if (process.env.COURIER_GATEWAY_URL) {
        const booking = await this.bookCourier({ tenantId, orderId, courier, trackingNo });
        if (booking.courierTrackingNo) {
          effectiveTrackingNo = booking.courierTrackingNo;
        }
      }

      return await this.uow.run(async () => {
        const order = await this.orders.transition(tenantId, orderId, 'shipped', by, { trackingNo: effectiveTrackingNo });
        const shipment = await this.shipping.createShipment(tenantId, orderId, courier, effectiveTrackingNo);
        const phone = order.customerSnapshot?.phone;
        if (phone) {
          await this.notifications.send({
            tenantId,
            channel: 'sms',
            template: 'order_shipped',
            recipient: phone,
            payload: { order: order.number, tracking: effectiveTrackingNo }
          });
        }
        await this.webhooks.dispatch(tenantId, 'order.shipped', {
          order: order.number,
          tracking_no: effectiveTrackingNo
        });
        return { order, shipment };
      });
    } catch (err) {
      throw this.mapError(err);
    }
  }

  // FR-SHP-003 / F-06 / F-24 / F-27 / F-017 / F-018: mark delivered + COD reconciliation + payments row
  // + deferred customer spend + capped commission + COD loyalty points inside a single UnitOfWork transaction.
  async codDelivered(tenantId: string, orderId: string, codAmountPaisa: number, by: string): Promise<unknown> {
    try {
      return await this.uow.run(async () => {
        const existing = await this.orders.findOrder(tenantId, orderId);
        if (!existing) throw new HttpException('ORDER_NOT_FOUND', 404);
        if (!existing.codFlag && codAmountPaisa > 0) {
          throw new HttpException(
            { code: 'NOT_COD_ORDER', message: 'Only COD orders can record a positive COD collection amount' },
            400
          );
        }
        if (codAmountPaisa > existing.totalPaisa) {
          throw new HttpException(
            { code: 'COD_EXCEEDS_TOTAL', message: 'Collected amount exceeds the order total' },
            400
          );
        }

        const shipment = await this.shipping.markDelivered(tenantId, orderId, codAmountPaisa);
        let order = await this.orders.transition(tenantId, orderId, 'delivered', by, {});
        if (existing.codFlag) {
          if (codAmountPaisa > 0) {
            const invoice = await this.orders.findInvoiceByOrder(tenantId, orderId);
            await this.orders.recordPayment?.(tenantId, orderId, {
              method: 'cash',
              amountPaisa: codAmountPaisa,
              invoiceId: invoice?.id
            });
          }
          const paid = await this.orders.setPaidPaisa(tenantId, orderId, codAmountPaisa);
          if (paid) order = paid;
        }

        // BR-16 / F-06: commission is computed on delivered ONLINE orders,
        // respecting the plan's commissionCapPaisa ceiling when configured.
        if (order.source !== 'pos') {
          const sub = await this.billing.getSubscription(tenantId);
          const plans = await this.billing.listPlans();
          const plan = plans.find((p) => p.id === sub?.planId);
          const rawCommission = Math.round((order.totalPaisa * (plan?.commissionBps ?? 0)) / 10000);
          const commissionPaisa =
            plan?.commissionCapPaisa != null
              ? Math.min(rawCommission, plan.commissionCapPaisa)
              : rawCommission;
          const updated = await this.orders.setCommission(tenantId, orderId, commissionPaisa);
          if (updated) order.commissionPaisa = updated.commissionPaisa;
        }

        const phone = order.customerSnapshot?.phone;
        // F-017 / F-27: Record COD customer spend and award loyalty points once payment is collected.
        if (phone && existing.codFlag && codAmountPaisa > 0) {
          await this.customers?.addSpendOnCollection?.(tenantId, phone, codAmountPaisa);
          const earned = Math.floor(codAmountPaisa / EARN_DIVISOR_PAISA);
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', order.id);
          }
        }

        if (phone) {
          const shopName = await this.resolveShopName(tenantId);
          await this.notifications.send({
            tenantId,
            channel: 'sms',
            template: 'order_delivered',
            recipient: phone,
            payload: { order: order.number, shop: shopName }
          });
        }
        await this.webhooks.dispatch(tenantId, 'order.delivered', {
          order: order.number,
          cod_paisa: codAmountPaisa,
          commission_paisa: order.commissionPaisa ?? null
        });
        return { order, shipment };
      });
    } catch (err) {
      throw this.mapError(err);
    }
  }

  // FR-SHP-004 / F-053: issue pickup OTP and notify the customer via SMS.
  async pickup(tenantId: string, orderId: string): Promise<{ code: string }> {
    const order = await this.orders.findOrder(tenantId, orderId);
    if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);
    if (order.status === 'cancelled' || order.status === 'delivered' || order.status === 'returned') {
      throw new HttpException(
        { code: 'INVALID_TRANSITION', message: 'Cannot issue pickup code for ' + order.status + ' order' },
        409
      );
    }
    const code = await this.shipping.issuePickupCode(tenantId, orderId);
    const phone = order.customerSnapshot?.phone;
    if (phone) {
      const shopName = await this.resolveShopName(tenantId);
      await this.notifications.send({
        tenantId,
        channel: 'sms',
        template: 'pickup_code_issued',
        recipient: phone,
        payload: { order: order.number, code, shop: shopName }
      });
    }
    return { code };
  }

  // FR-SHP-004 / P3-H02 / F-018 / F-053: verify pickup OTP (with 5-attempt lockout) and complete the pickup order atomically.
  async verifyPickup(tenantId: string, orderId: string, code: string, by: string): Promise<unknown> {
    try {
      const precheck = await this.orders.findOrder(tenantId, orderId);
      if (!precheck) throw new HttpException('ORDER_NOT_FOUND', 404);
      if (precheck.status === 'cancelled' || precheck.status === 'delivered' || precheck.status === 'returned') {
        throw new HttpException(
          { code: 'INVALID_TRANSITION', message: 'Cannot verify pickup code for ' + precheck.status + ' order' },
          409
        );
      }

      // F-053: Verify pickup code before uow.run so failed attempt counters persist even when 400/429 is thrown.
      let shipment;
      try {
        shipment = await this.shipping.verifyPickupCode(tenantId, orderId, code);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'PICKUP_CODE_LOCKED') {
          throw new HttpException(
            { code: 'PICKUP_CODE_LOCKED', message: 'Pickup code locked after 5 failed attempts; issue a new code' },
            429
          );
        }
        if (msg === 'INVALID_PICKUP_CODE') {
          throw new HttpException({ code: 'INVALID_PICKUP_CODE', message: 'Invalid or expired pickup code' }, 400);
        }
        if (msg === 'PICKUP_CODE_EXPIRED') {
          throw new HttpException(
            { code: 'PICKUP_CODE_EXPIRED', message: 'Pickup code has expired; issue a new code' },
            400
          );
        }
        throw err;
      }

      return await this.uow.run(async () => {
        const existing = await this.orders.findOrder(tenantId, orderId);
        if (!existing) throw new HttpException('ORDER_NOT_FOUND', 404);

        let order = await this.orders.transition(tenantId, orderId, 'delivered', by, {});
        if (existing.codFlag) {
          if (existing.totalPaisa > 0) {
            const invoice = await this.orders.findInvoiceByOrder(tenantId, orderId);
            await this.orders.recordPayment?.(tenantId, orderId, {
              method: 'cash',
              amountPaisa: existing.totalPaisa,
              invoiceId: invoice?.id
            });
          }
          const paid = await this.orders.setPaidPaisa(tenantId, orderId, existing.totalPaisa);
          if (paid) order = paid;
        }

        if (order.source !== 'pos') {
          const sub = await this.billing.getSubscription(tenantId);
          const plans = await this.billing.listPlans();
          const plan = plans.find((p) => p.id === sub?.planId);
          const rawCommission = Math.round((order.totalPaisa * (plan?.commissionBps ?? 0)) / 10000);
          const commissionPaisa =
            plan?.commissionCapPaisa != null
              ? Math.min(rawCommission, plan.commissionCapPaisa)
              : rawCommission;
          const updated = await this.orders.setCommission(tenantId, orderId, commissionPaisa);
          if (updated) order.commissionPaisa = updated.commissionPaisa;
        }

        const phone = order.customerSnapshot?.phone;
        if (phone && existing.codFlag && existing.totalPaisa > 0) {
          await this.customers?.addSpendOnCollection?.(tenantId, phone, existing.totalPaisa);
          const earned = Math.floor(existing.totalPaisa / EARN_DIVISOR_PAISA);
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', order.id);
          }
        }

        if (phone) {
          const shopName = await this.resolveShopName(tenantId);
          await this.notifications.send({
            tenantId,
            channel: 'sms',
            template: 'order_delivered',
            recipient: phone,
            payload: { order: order.number, shop: shopName }
          });
        }
        await this.webhooks.dispatch(tenantId, 'order.delivered', {
          order: order.number,
          cod_paisa: existing.codFlag ? existing.totalPaisa : 0,
          commission_paisa: order.commissionPaisa ?? null
        });
        return { verified: true, order, shipment };
      });
    } catch (err) {
      throw this.mapError(err);
    }
  }
}
