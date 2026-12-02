import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UnitOfWork } from '../../database/unit-of-work';
import { withTx } from '../../database/tx-context';
import { BillingRepository } from '../billing/billing.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository, TRANSITIONS } from '../orders/orders.repository';
import {
  CourierProviderInput,
  CourierProviderRecord,
  ShipmentRecord,
  ShippingRepository
} from './shipping.repository';

// shp-03 (2.16): the gateway booking attempt is no longer reduced to a
// tracking number — booking id, label URL and a non-blocking warning for
// failures all travel with the result and are persisted on the shipment.
export interface CourierBookingResult {
  booked: boolean;
  courierTrackingNo: string;
  gateway: string;
  gatewayBookingId?: string;
  labelUrl?: string;
  bookingStatus?: string;
  warning?: string;
}

// SYS3-FIN-002: commission basis — the amount actually COLLECTED for COD
// (under-collection is legal and must not attract commission on the portion
// the shop never received), the invoice total for prepaid.
export function computeCommissionBasisPaisa(codFlag: boolean, codAmountPaisa: number, totalPaisa: number): number {
  return codFlag ? Math.min(codAmountPaisa, totalPaisa) : totalPaisa;
}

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

  // SYS3-API-003: in-process booking-claim fallback for the no-DataSource
  // (dev/test) mode. The production claim is a DB row (shipment_booking_claims,
  // migration 084) so it is atomic across instances; the in-memory Set only
  // needs to serialize within one process.
  private readonly bookingClaims = new Set<string>();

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
    // AUD-C2-009: return the mapped exception for known domain codes; rethrow
    // everything else so ProblemFilter emits its redacted INTERNAL_ERROR.
    if (message === 'ORDER_NOT_FOUND' || message === 'SHIPMENT_NOT_FOUND') {
      return new HttpException(message, 404);
    }
    if (message === 'INVALID_TRANSITION') return new HttpException(message, 409);
    if (message === 'PAYMENT_ALREADY_RECORDED') return new HttpException(message, 409);
    throw err;
  }

  // PR4-02 / P5-B06 / shp-03 (2.16): gateway URL resolves from the per-tenant
  // provider catalog (courier_providers.base_url) with the platform
  // COURIER_GATEWAY_URL as the default. Booking id + label URL are kept, and
  // failures surface as a non-blocking `warning` (manual tracking remains the
  // FR-SHP-005 fallback — it is no longer silent). shp-02 invariants hold:
  // no tracking number is ever fabricated.
  // Review fixes folded in: (a) an ENABLED provider with no URL resolves
  // emits a warning instead of silently skipping; (b) the pre-fetched
  // provider is passed in so fulfill() and bookCourier share ONE read (no
  // interleaving with a concurrent PATCH); (c) redirects are NOT followed
  // (redirect: 'manual' — a validated URL must not bounce to an unvalidated
  // host); (d) the resolved addresses are re-verified immediately before the
  // fetch and the booking aborts if they changed (DNS-rebinding window).
  async bookCourier(
    params: {
      tenantId: string;
      orderId: string;
      courier: string;
      trackingNo?: string;
    },
    preFetchedProvider?: CourierProviderRecord | undefined
  ): Promise<CourierBookingResult> {
    const provider =
      preFetchedProvider !== undefined
        ? preFetchedProvider
        : await this.shipping.findCourierProvider(params.tenantId, params.courier.trim().toLowerCase());
    const manualFallback: CourierBookingResult = {
      booked: false,
      courierTrackingNo: params.trackingNo || '',
      gateway: 'manual_fallback'
    };

    if (provider && !provider.enabled) return manualFallback;
    const gatewayUrl = (provider?.baseUrl ?? '') || process.env.COURIER_GATEWAY_URL || '';
    if (!gatewayUrl || typeof fetch !== 'function') {
      // Review fix (a): an ENABLED provider without any gateway URL is a
      // configuration gap, not an intentional opt-out (only the DISABLED
      // case is documented as silent) — surface it.
      if (provider) {
        return {
          ...manualFallback,
          gateway: params.courier,
          warning: 'No gateway URL configured for courier ' + provider.code + '; manual tracking used'
        };
      }
      return manualFallback;
    }

    // Tenant-supplied base URLs pass the same SSRF guard as webhooks
    // (F-07/F-022) with DNS resolution; the operator-configured env default
    // is trusted config. The resolved addresses are kept and re-verified
    // immediately before the fetch (review fix d).
    let resolvedAddresses: string[] | undefined;
    if (provider?.baseUrl) {
      try {
        resolvedAddresses = await this.webhooks.assertSafeUrl(provider.baseUrl, true);
      } catch (err) {
        const msg =
          err instanceof HttpException
            ? ((err.getResponse() as { message?: unknown })?.message ?? err.message)
            : String(err);
        return { ...manualFallback, gateway: params.courier, warning: 'Courier gateway URL rejected: ' + String(msg) };
      }
    }

    if (provider?.baseUrl && resolvedAddresses) {
      try {
        const recheck = await this.webhooks.assertSafeUrl(provider.baseUrl, true);
        const same =
          recheck.length === resolvedAddresses.length &&
          recheck.every((a) => resolvedAddresses!.includes(a));
        if (!same) {
          return {
            ...manualFallback,
            gateway: params.courier,
            warning: 'Courier gateway host resolution changed during booking; manual tracking used'
          };
        }
      } catch (err) {
        const msg =
          err instanceof HttpException
            ? ((err.getResponse() as { message?: unknown })?.message ?? err.message)
            : String(err);
        return { ...manualFallback, gateway: params.courier, warning: 'Courier gateway URL rejected: ' + String(msg) };
      }
    }

    const startedAt = Date.now();
    try {
      let res: { ok: boolean; status: number; statusText: string; json: () => Promise<Record<string, unknown>> };
      if (resolvedAddresses && resolvedAddresses.length > 0) {
        // SYS3-SEC-002: route tenant-supplied base URLs through the same
        // pinned-address connect webhook delivery uses, so the socket can only
        // reach the addresses assertSafeUrl validated moments earlier — the
        // plain fetch below would re-resolve DNS and reopen the rebinding
        // window. The platform env default (no tenant baseUrl) stays a trusted
        // config and keeps the global fetch path.
        const pinned = await this.webhooks.postPinnedJson(
          gatewayUrl,
          resolvedAddresses,
          { 'Content-Type': 'application/json' },
          JSON.stringify(params),
          5000
        );
        res = {
          ok: pinned.status >= 200 && pinned.status < 300,
          status: pinned.status,
          statusText: '',
          json: async () => {
            try {
              return JSON.parse(pinned.body || '{}') as Record<string, unknown>;
            } catch {
              return {} as Record<string, unknown>;
            }
          }
        };
      } else {
        res = await fetch(gatewayUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(5000),
          // Review fix (c): never follow redirects — the validated URL must
          // stay the destination (webhook parity).
          redirect: 'manual'
        });
      }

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
        return {
          ...manualFallback,
          gateway: params.courier,
          warning: `Courier booking failed (HTTP ${res.status} ${res.statusText}); manual tracking was used`
        };
      }

      const data = (await res.json()) as {
        trackingNo?: unknown;
        tracking_no?: unknown;
        bookingId?: unknown;
        booking_id?: unknown;
        labelUrl?: unknown;
        label_url?: unknown;
        status?: unknown;
      };
      // review fix: normalize the gateway status into the CHECK-constrained
      // set {'booked','pending','failed'} — anything else persists as 'booked'
      // so fulfillment can never crash on a shipment CHECK violation.
      const bookingStatus =
        typeof data.status === 'string' &&
        ['booked', 'pending', 'failed'].includes(data.status.trim().toLowerCase())
          ? data.status.trim().toLowerCase()
          : 'booked';
      // review fix: only persist label URLs with an http(s) scheme — a
      // gateway-supplied javascript: URL must never reach the UI.
      let labelUrl: string | undefined;
      const rawLabel = data.labelUrl ?? data.label_url;
      if (typeof rawLabel === 'string' && rawLabel.length > 0) {
        try {
          const parsed = new URL(rawLabel);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') labelUrl = rawLabel;
        } catch {
          // leave undefined — the label is not printable but the booking stands
        }
      }
      // review fix: booking id and tracking numbers are persisted only when
      // the gateway actually sent strings.
      const gatewayBookingId =
        typeof data.bookingId === 'string' && data.bookingId.length > 0
          ? data.bookingId
          : typeof data.booking_id === 'string' && data.booking_id.length > 0
            ? data.booking_id
            : undefined;
      const gatewayTrackingNo =
        typeof data.trackingNo === 'string' && data.trackingNo.length > 0
          ? data.trackingNo
          : typeof data.tracking_no === 'string' && data.tracking_no.length > 0
            ? data.tracking_no
            : undefined;
      return {
        booked: true,
        courierTrackingNo: gatewayTrackingNo || params.trackingNo || '',
        gateway: params.courier,
        gatewayBookingId,
        labelUrl,
        bookingStatus
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      this.logCourierError({
        gateway: params.courier || 'courier_gateway',
        orderId: params.orderId,
        durationMs: Date.now() - startedAt,
        transient: true,
        error: isTimeout ? 'Courier booking timed out after 5000ms' : (err?.message || String(err))
      });
      return {
        ...manualFallback,
        gateway: params.courier,
        warning:
          (isTimeout ? 'Courier booking timed out after 5000ms' : 'Courier booking failed: ' + (err?.message || String(err))) +
          '; manual tracking was used'
      };
    }
  }

  // shp-02: trackShipment (the only consumer of COURIER_TRACKING_URL) is
  // deleted — its fabricated 'in_transit' fallback events were dead code that
  // synthesized tracking data. FR-SHP-005/006 remain future work; a real
  // endpoint must return an explicit 'tracking_unavailable' state and never
  // synthesize events.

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

  // SYS3-API-003: atomically claim the right to book this order's courier. The
  // DB path uses an INSERT ... ON CONFLICT (order_id) DO NOTHING so concurrent
  // fulfills serialize BEFORE the external gateway call instead of both
  // booking then racing on transition('shipped'). The no-DB path uses a
  // process-local Set (single-instance dev/test mode).
  private async claimBooking(tenantId: string, orderId: string): Promise<boolean> {
    if (this.dataSource?.isInitialized) {
      return withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        // Prune stale claims left behind by a crashed runner before claiming.
        await em.query(
          `DELETE FROM shipment_booking_claims WHERE order_id = $1::uuid AND claimed_at < now() - interval '15 minutes'`,
          [orderId]
        );
        const rows: { order_id: string }[] = await em.query(
          `INSERT INTO shipment_booking_claims (tenant_id, order_id) VALUES ($1, $2::uuid)
           ON CONFLICT (order_id) DO NOTHING RETURNING order_id::text AS order_id`,
          [tenantId, orderId]
        );
        return Array.isArray(rows) && rows.length > 0;
      });
    }
    if (this.bookingClaims.has(orderId)) return false;
    this.bookingClaims.add(orderId);
    return true;
  }

  private async releaseBooking(tenantId: string, orderId: string): Promise<void> {
    if (this.dataSource?.isInitialized) {
      try {
        await withTx(this.dataSource, async (em) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
          await em.query('DELETE FROM shipment_booking_claims WHERE order_id = $1::uuid', [orderId]);
        });
      } catch {
        // best-effort: the claim expires on its own in 15 minutes
      }
      return;
    }
    this.bookingClaims.delete(orderId);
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

      // SYS3-API-003: claim BEFORE the external booking so two concurrent
      // fulfills cannot both reach the gateway (the loser gets a clean 409
      // instead of issuing a duplicate courier booking that is never rolled
      // back). The claim is released whether the transition succeeds or fails.
      if (!(await this.claimBooking(tenantId, orderId))) {
        throw new HttpException(
          { code: 'FULFILLMENT_IN_PROGRESS', message: 'This order is already being fulfilled' },
          409
        );
      }

      // shp-03 (2.16): attempt a gateway booking whenever the tenant has an
      // ENABLED provider (bookCourier emits a warning when no URL is
      // configured) or no provider but the platform env default is set.
      // Review fix: the pre-fetched provider is passed into bookCourier so
      // gate and booking share ONE read.
      let effectiveTrackingNo = trackingNo;
      let booking: CourierBookingResult | undefined;
      const provider = await this.shipping.findCourierProvider(tenantId, courier.trim().toLowerCase());
      const gatewayConfigured = !!(provider?.enabled || (!provider && process.env.COURIER_GATEWAY_URL));
      if (gatewayConfigured) {
        booking = await this.bookCourier({ tenantId, orderId, courier, trackingNo }, provider);
        if (booking.courierTrackingNo) {
          effectiveTrackingNo = booking.courierTrackingNo;
        }
      }

      const result = await this.uow.run(async () => {
        const order = await this.orders.transition(tenantId, orderId, 'shipped', by, { trackingNo: effectiveTrackingNo });
        const shipment = await this.shipping.createShipment(
          tenantId,
          orderId,
          courier,
          effectiveTrackingNo,
          booking
            ? {
                gatewayBookingId: booking.gatewayBookingId,
                labelUrl: booking.labelUrl,
                bookingStatus: booking.booked ? booking.bookingStatus || 'booked' : 'failed',
                bookingWarning: booking.warning
              }
            : undefined
        );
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
        return { order, shipment, courierBooking: booking ?? null };
      });
      await this.releaseBooking(tenantId, orderId);
      return result;
    } catch (err) {
      await this.releaseBooking(tenantId, orderId);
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
        // SYS4-DSH-002: money is integer paisa. A NaN/float/negative amount
        // (e.g. a cleared or 3-decimal prompt that serialized to null upstream)
        // must fail with an actionable error, never reach the money path. This
        // is defense-in-depth on top of the controller DTO's @IsInt @Min(0).
        if (!Number.isFinite(codAmountPaisa) || !Number.isInteger(codAmountPaisa) || codAmountPaisa < 0) {
          throw new HttpException(
            { code: 'COD_AMOUNT_INVALID', message: 'cod_amount_paisa must be a non-negative whole number of paisa' },
            400
          );
        }
        // SYS3-API-008: COD collection must follow a real shipment. Reject any
        // order that was never shipped (mirrors fulfill's source-state
        // precheck) so commission, loyalty and spend cannot be recorded for an
        // order with no courier booking. verifyPickup remains the
        // confirmed/processing -> delivered pickup reconciliation path.
        if (existing.status !== 'shipped') {
          throw new HttpException(
            { code: 'INVALID_TRANSITION', message: 'COD delivery requires a shipped order' },
            409
          );
        }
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
// SYS3-FIN-002: commission is charged on the amount actually
          // COLLECTED, not the invoice total. COD under-collection is legal
          // (the endpoint only rejects > total), so a shop must not be charged
          // commission on the tax/shipping/under-collected portion it never
          // received. Prepaid online orders collected the full total at
          // checkout, so the basis is unchanged for them.
          const commissionBasisPaisa = computeCommissionBasisPaisa(existing.codFlag, codAmountPaisa, order.totalPaisa);
          const rawCommission = Math.round((commissionBasisPaisa * (plan?.commissionBps ?? 0)) / 10000);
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
          const loyaltyCfg = await this.loyalty.getConfig(tenantId);
          const earned = loyaltyCfg.enabled ? Math.floor(codAmountPaisa / loyaltyCfg.earnDivisorPaisa) : 0;
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', order.id);
            // SYS2-backend-api-006: persist the exact award for rate-change-safe clawbacks.
            await this.orders.setLoyaltyEarnedPoints(tenantId, order.id, earned);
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
          const loyaltyCfg = await this.loyalty.getConfig(tenantId);
          const earned = loyaltyCfg.enabled ? Math.floor(existing.totalPaisa / loyaltyCfg.earnDivisorPaisa) : 0;
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', order.id);
            // SYS2-backend-api-006: persist the exact award for rate-change-safe clawbacks.
            await this.orders.setLoyaltyEarnedPoints(tenantId, order.id, earned);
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

  // shp-03 (2.16): courier provider catalog — per-tenant enablement; tenant
  // gateway URLs pass the same SSRF guard as webhooks (with DNS resolution)
  // before they are saved.
  async listCouriers(tenantId: string): Promise<CourierProviderRecord[]> {
    return this.shipping.listCourierProviders(tenantId);
  }

  async upsertCourier(tenantId: string, input: CourierProviderInput): Promise<CourierProviderRecord> {
    if (input.baseUrl) await this.assertCourierUrl(input.baseUrl);
    if (input.trackingUrl) await this.assertCourierUrl(input.trackingUrl);
    return this.shipping.upsertCourierProvider(tenantId, { ...input, code: input.code.trim().toLowerCase() });
  }

  async updateCourier(
    tenantId: string,
    id: string,
    input: Partial<CourierProviderInput>
  ): Promise<CourierProviderRecord | undefined> {
    if (input.baseUrl) await this.assertCourierUrl(input.baseUrl);
    if (input.trackingUrl) await this.assertCourierUrl(input.trackingUrl);
    return this.shipping.updateCourierProvider(tenantId, id, {
      ...input,
      code: input.code?.trim().toLowerCase()
    });
  }

  private async assertCourierUrl(raw: string): Promise<void> {
    try {
      await this.webhooks.assertSafeUrl(raw, true);
    } catch (err) {
      const message =
        err instanceof HttpException
          ? ((err.getResponse() as { message?: unknown })?.message ?? err.message)
          : String(err);
      throw new HttpException({ code: 'COURIER_URL_INVALID', message: String(message) }, 400);
    }
  }

  // FR-SHP-002 (print a pack list): order, customer, and line items resolved
  // in one read — no gateway call, printable from the dashboard.
  // Review fix: only lines still being shipped ('deducted') are listed and
  // counted — restored/refunded lines must not appear on the pack list.
  async packList(tenantId: string, orderId: string): Promise<unknown> {
    const order = await this.orders.findOrder(tenantId, orderId);
    if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);
    const shipment = await this.shipping.findShipment(tenantId, orderId);
    const shop = await this.resolveShopName(tenantId);
    const shippable = order.items.filter((i) => i.status === 'deducted');
    return {
      order_number: order.number,
      order_status: order.status,
      shop,
      customer: {
        name: order.customerSnapshot?.name ?? null,
        phone: order.customerSnapshot?.phone ?? null,
        address: order.customerSnapshot?.address ?? null
      },
      courier: shipment?.courier ?? 'self',
      tracking_no: shipment?.trackingNo ?? order.trackingNo ?? null,
      items: shippable.map((i) => ({ sku: i.sku, name: i.name, qty: i.qty })),
      total_items: shippable.reduce((n, i) => n + i.qty, 0),
      generated_at: new Date().toISOString()
    };
  }

  // shp-03 (2.16): shipment detail incl. gateway booking id, label URL and
  // booking warning — label printing opens labelUrl, and the warning is how
  // operators learn a booking fell back to manual tracking.
  // Review fix: pickupCode (a 4-digit OTP hash) is NOT returned to callers —
  // no consumer of this endpoint needs it and exposing it invites brute
  // forcing; issue/verify stay on their own endpoints.
  async getShipment(tenantId: string, orderId: string): Promise<ShipmentRecord> {
    const shipment = await this.shipping.findShipment(tenantId, orderId);
    if (!shipment) throw new HttpException('SHIPMENT_NOT_FOUND', 404);
    const { pickupCode: _pickupCode, ...rest } = shipment;
    void _pickupCode;
    return rest as ShipmentRecord;
  }
}
