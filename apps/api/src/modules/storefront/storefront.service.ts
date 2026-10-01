import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { withTx } from '../../database/tx-context';
import { UnitOfWork } from '../../database/unit-of-work';
import { OtpService } from '../auth/otp.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { EARN_DIVISOR_PAISA, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrderLineRecord, OrdersRepository } from '../orders/orders.repository';
import { ShippingRepository } from '../shipping/shipping.repository';

// Dev fallback used only when no database is configured.
const DEMO_TENANT = '11111111-1111-4111-8111-111111111111';

const SHOPS = [
  {
    slug: 'demo-shop',
    tenantId: DEMO_TENANT,
    name: 'Demo Clothing Store',
    city: 'Lahore',
    description: 'Lawn suits, kameez, and everyday wear.',
    categories: ['Kameez', 'Shalwar', 'Dupatta'],
    deliveryNote: 'Lahore 1-2 days, nationwide 3-5 days'
  }
];

interface ShopInfo {
  slug: string;
  tenantId: string;
  name: string;
  city?: string;
  description?: string;
  categories: string[];
  deliveryNote?: string;
}

@Injectable()
export class StorefrontService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly orders: OrdersRepository,
    private readonly uow: UnitOfWork,
    private readonly shipping: ShippingRepository,
    private readonly customers: CustomerRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly jwt: JwtService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  // Shop resolution from the tenants table (approved, non-deleted); the
  // hardcoded demo list remains only as the no-database fallback (H-03).
  private async resolveShop(slug: string): Promise<ShopInfo> {
    if (this.dataSource) {
      const rows: {
        id: string;
        slug: string;
        name: string;
        settings: { city?: string; description?: string; categories?: string[]; delivery_note?: string } | null;
      }[] = await this.dataSource.query(
        "SELECT id::text AS id, slug, name, settings FROM tenants WHERE slug = $1 AND status = 'approved' AND deleted_at IS NULL",
        [slug]
      );
      if (rows.length > 0) {
        const s = rows[0].settings ?? {};
        return {
          tenantId: rows[0].id,
          slug: rows[0].slug,
          name: rows[0].name,
          city: s.city,
          description: s.description,
          categories: s.categories ?? [],
          deliveryNote: s.delivery_note
        };
      }
    }
    const shop = SHOPS.find((s) => s.slug === slug);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    return shop;
  }

  async shopInfo(slug: string): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    const featured = (await this.catalog.listProducts(shop.tenantId, { status: 'active' })).data.slice(0, 6);
    return { ...shop, featured };
  }

  // FR-STF-002: public catalog with filters; only active products are visible.
  async products(slug: string, filters: { search?: string; category?: string; page?: string; page_size?: string }): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    const result = await this.catalog.listProducts(shop.tenantId, { search: filters.search, status: 'active' });
    const size = Math.min(Number(filters.page_size) || 20, 100);
    const p = Math.max(Number(filters.page) || 1, 1);
    const start = (p - 1) * size;
    return {
      data: result.data.slice(start, start + size),
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  // FR-STF-004: guest/registered checkout, COD or prepaid.
  // Prepaid requires a configured gateway (SEC-03); idempotency keys are
  // claimed inside the checkout transaction (NFR-013) so replays return the
  // original order instead of creating duplicates.
  async checkout(
    slug: string,
    input: { customer: { name: string; phone: string; address?: string }; payment: 'cod' | 'prepaid'; items: { variantId: string; qty: number }[]; zoneId?: string },
    idempotencyKey?: string
  ): Promise<unknown> {
    const shop = await this.resolveShop(slug);

    // SEC-02/C-4: no gateway integration exists — never fabricate a captured
    // payment. Even the explicit sandbox flag records the payment as sandbox.
    if (input.payment === 'prepaid' && process.env.GATEWAY_PROVIDER !== 'sandbox-capture') {
      throw new HttpException(
        { code: 'PREPAID_UNAVAILABLE', message: 'Prepaid checkout is not enabled' },
        400
      );
    }

    let subtotalPaisa = 0;
    const lines: OrderLineRecord[] = [];
    for (const item of input.items) {
      const lookup = await this.catalog.findVariant(shop.tenantId, item.variantId);
      if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);
      if (lookup.variant.stock < item.qty) {
        throw new HttpException(
          { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock for ' + lookup.variant.sku },
          409
        );
      }
      subtotalPaisa += lookup.variant.pricePaisa * item.qty;
      lines.push({
        variantId: lookup.variant.id,
        name: lookup.product.name,
        sku: lookup.variant.sku,
        qty: item.qty,
        unitPricePaisa: lookup.variant.pricePaisa,
        discountPaisa: 0,
        taxPaisa: 0,
        status: 'deducted' as const,
        returnedQty: 0
      });
    }
    // FR-SHP-001: zone charge (free above the zone threshold). An unknown
    // zone is rejected instead of silently granting free shipping (M-04).
    let shippingPaisa = 0;
    if (input.zoneId) {
      const zone = await this.shipping.findZone(shop.tenantId, input.zoneId);
      if (!zone) {
        throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Delivery zone not found' }, 400);
      }
      if (!(zone.freeAbovePaisa && subtotalPaisa >= zone.freeAbovePaisa)) {
        shippingPaisa = zone.chargePaisa;
      }
    }

    const now = new Date().toISOString();
    const isCod = input.payment === 'cod';
    // Stock deduction + order creation commit atomically (BR-05).
    const result = await this.uow.run(async () => {
      // NFR-013: claim the idempotency key first; replays return the stored
      // response without touching stock or creating a second order.
      if (idempotencyKey) {
        const owned = await this.orders.tryClaimCheckout(shop.tenantId, idempotencyKey);
        if (!owned) {
          const replay = await this.orders.getCheckoutReplay(shop.tenantId, idempotencyKey);
          if (replay) return replay as { order: unknown; track_url: string };
          throw new HttpException(
            { code: 'CHECKOUT_IN_PROGRESS', message: 'A checkout with this idempotency key is already in progress' },
            409
          );
        }
      }
      for (const item of input.items) {
        await this.catalog.adjustStock(shop.tenantId, item.variantId, -item.qty, 'sale', 'storefront checkout', 'customer');
      }
      // FR-CRM: the order creates/updates the customer record atomically.
      await this.customers.upsertByPhone(shop.tenantId, {
        phone: input.customer.phone,
        name: input.customer.name,
        address: input.customer.address
      });
      await this.customers.touchOnOrder(shop.tenantId, input.customer.phone, subtotalPaisa + shippingPaisa);
      const earned = Math.floor((subtotalPaisa + shippingPaisa) / EARN_DIVISOR_PAISA);
      if (earned > 0) {
        await this.loyalty.earn(shop.tenantId, input.customer.phone, earned, 'earn_order', undefined);
      }
      const created = await this.orders.addOrder({
        id: randomUUID(),
        tenantId: shop.tenantId,
        number: await this.orders.nextNumber(shop.tenantId, 'ORD'),
        source: 'storefront',
        status: 'pending',
        customerSnapshot: { name: input.customer.name, phone: input.customer.phone, address: input.customer.address },
        subtotalPaisa,
        discountPaisa: 0,
        taxPaisa: 0,
        shippingPaisa,
        totalPaisa: subtotalPaisa + shippingPaisa,
        paidPaisa: isCod ? 0 : subtotalPaisa + shippingPaisa,
        codFlag: isCod,
        payments: isCod ? [] : [{ method: 'card', amountPaisa: subtotalPaisa, gatewayRef: 'sandbox-capture' }],
        items: lines,
        timeline: [{ status: 'pending', at: now, by: 'customer' }],
        createdAt: now
      });
      const response = {
        order: created,
        track_url: '/api/v1/track/' + created.number + '?phone=' + encodeURIComponent(input.customer.phone)
      };
      if (idempotencyKey) {
        await this.orders.completeCheckout(shop.tenantId, idempotencyKey, created.number, response);
      }
      return response;
    });
    // FR-NTF-002: checkout confirmation (dev SMS log).
    const placed = (result as { order?: { number?: string; totalPaisa?: number } })?.order;
    if (placed?.number) {
      await this.notifications.send({
        tenantId: shop.tenantId,
        channel: 'sms',
        template: 'order_placed',
        recipient: input.customer.phone,
        payload: { order: placed.number, total: placed.totalPaisa ?? 0 }
      });
    }
    return result;
  }

  // FR-STF-005: public tracking by order number + phone.
  async track(orderNumber: string, phone?: string): Promise<unknown> {
    if (!phone) throw new HttpException('PHONE_REQUIRED', 400);
    const order = await this.orders.findOrderPublic(orderNumber, phone);
    if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);
    let items: unknown[] = [];
    if (this.dataSource) {
      items = await this.dataSource.query('SELECT * FROM public_order_items($1, $2)', [orderNumber, phone]);
    }
    return {
      number: order.number,
      status: order.status,
      timeline: order.timeline.map((t) => ({ status: t.status, at: t.at })),
      tracking_no: order.trackingNo ?? null,
      items
    };
  }

  // FR-ORD-008: customer return request. Creation goes through the
  // SECURITY DEFINER function (public_create_return_request) so the phone
  // check, quantity bounding, and tenant resolution stay server-side.
  async createReturn(input: {
    orderNumber: string;
    phone: string;
    orderItemId: string;
    qty: number;
    reason: string;
  }): Promise<unknown> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const rows: { result: { ok: boolean; id?: string; code?: string } }[] = await this.dataSource.query(
      'SELECT public_create_return_request($1, $2, $3, $4, $5) AS result',
      [input.orderNumber, input.phone, input.orderItemId, input.qty, input.reason]
    );
    const result = rows[0]?.result ?? { ok: false, code: 'FAILED' };
    if (!result.ok) {
      const code = result.code ?? 'FAILED';
      if (code === 'ORDER_NOT_FOUND') throw new HttpException({ code, message: 'Order not found' }, 404);
      if (code === 'ITEM_NOT_IN_ORDER') throw new HttpException({ code, message: 'Item does not belong to this order' }, 400);
      if (code === 'PENDING_EXISTS') throw new HttpException({ code, message: 'A return request is already pending for this item' }, 409);
      if (code === 'QTY_EXCEEDS') throw new HttpException({ code, message: 'Return quantity exceeds the sold quantity' }, 400);
      throw new HttpException({ code, message: 'Return request failed' }, 400);
    }
    return { ok: true, id: result.id };
  }

  // FR-STF-006: customer account session — OTP scoped to the shop slug.
  async customerOtpRequest(slug: string, phone: string): Promise<{ expires_in: number; dev_code?: string }> {
    const shop = await this.resolveShop(slug);
    const r = this.otp.request(phone, 'customer:' + shop.tenantId);
    return { expires_in: r.expiresIn, dev_code: r.devCode };
  }

  async customerOtpVerify(
    slug: string,
    phone: string,
    code: string
  ): Promise<{ access_token: string; user: Record<string, unknown> }> {
    const shop = await this.resolveShop(slug);
    if (!this.otp.verify(phone, 'customer:' + shop.tenantId, code)) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired code' }, 401);
    }
    // Customer token: tenant scoping comes from the shop the customer logged
    // into; it can only access customer-facing storefront endpoints.
    const payload: Record<string, unknown> = {
      sub: phone,
      phone,
      role: 'customer',
      customer: true,
      tenant_id: shop.tenantId
    };
    return {
      access_token: this.jwt.sign(payload),
      user: { id: phone, phone, name: '', email: null, locale: 'en' }
    };
  }

  // FR-STF-006: authenticated customer view — order history + return status.
  private resolveCustomerToken(authorization?: string): { tenantId: string; phone: string } {
    if (!authorization?.startsWith('Bearer ')) {
      throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Bearer token required' }, 401);
    }
    let payload: Record<string, unknown>;
    try {
      payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
    } catch {
      throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401);
    }
    if (payload.customer !== true || !payload.tenant_id || !payload.sub) {
      throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Customer token required' }, 401);
    }
    return { tenantId: String(payload.tenant_id), phone: String(payload.sub) };
  }

  private async mePayload(tenantId: string, phone: string): Promise<unknown> {
    if (!this.dataSource) return { profile: { phone, name: '', addresses: [] }, orders: [], returns: [] };
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const orders = await em.query(
        `SELECT number, status, total_paisa, cod_flag, created_at::text AS created_at,
                customer_snapshot->>'name' AS customer_name, timeline
           FROM orders
          WHERE tenant_id = $1 AND customer_snapshot->>'phone' = $2
          ORDER BY created_at DESC
          LIMIT 50`,
        [tenantId, phone]
      );
      const returns = await em.query(
        `SELECT rr.id::text AS id, rr.status, rr.reason, rr.requested_qty, rr.resolution,
                rr.created_at::text AS created_at, o.number AS order_number,
                i.name_snapshot AS item_name, i.sku_snapshot AS sku
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
           JOIN order_items i ON i.id = rr.order_item_id
          WHERE rr.tenant_id = $1 AND rr.customer_phone = $2
          ORDER BY rr.created_at DESC
          LIMIT 50`,
        [tenantId, phone]
      );
      const custRows: { addresses: string[] | null }[] = await em.query(
        'SELECT addresses FROM customers WHERE tenant_id = $1 AND phone = $2',
        [tenantId, phone]
      );
      const name: string = orders[0]?.customer_name ?? '';
      return { profile: { phone, name, addresses: custRows[0]?.addresses ?? [] }, orders, returns };
    });
  }

  async customerMe(authorization?: string): Promise<unknown> {
    const { tenantId, phone } = this.resolveCustomerToken(authorization);
    return this.mePayload(tenantId, phone);
  }

  // FR-STF-006: replace the customer's saved addresses (address book).
  async customerPatchAddresses(authorization: string | undefined, addresses: string[]): Promise<unknown> {
    const { tenantId, phone } = this.resolveCustomerToken(authorization);
    const clean = addresses
      .map((a) => a.trim())
      .filter(Boolean)
      .slice(0, 20);
    await this.customers.updateAddresses(tenantId, phone, clean);
    return this.mePayload(tenantId, phone);
  }
}
