import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { calculateOrderTotals, normalizePhone, TaxClassConfig } from '@clothmarket/shared';
import { assertSubscriptionActive } from '../../common/billing/subscription-gate';
import { getTxEntityManager, withRead, withTx } from '../../database/tx-context';
import { UnitOfWork } from '../../database/unit-of-work';
import { OtpService } from '../auth/otp.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CatalogService } from '../catalog/catalog.service';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrderLineRecord, OrdersRepository } from '../orders/orders.repository';
import { OrdersService } from '../orders/orders.service';
import { ShippingRepository } from '../shipping/shipping.repository';
import { StorefrontProfileDto } from './dto/storefront.dto';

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
  taxClasses?: TaxClassConfig[];
}

@Injectable()
export class StorefrontService {
  // ARCH-011 (6.4): repositories are injected for READS only (public
  // catalog/order lookups, idempotency replays). Checkout mutations route
  // through the domain-service facades — CatalogService.reserveForCheckout
  // and OrdersService.fulfillCheckout plus the claim pass-throughs.
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly orders: OrdersRepository,
    private readonly uow: UnitOfWork,
    private readonly catalogService: CatalogService,
    private readonly ordersService: OrdersService,
    private readonly shipping: ShippingRepository,
    private readonly customers: CustomerRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly jwt: JwtService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationService,
    private readonly webhooks: WebhooksService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private async resolveShop(slug: string): Promise<ShopInfo> {
    // ARCH-001: the dev fixture is reachable ONLY when no database is
    // configured. With a DataSource, a missing/non-approved row is a hard
    // 404, so a suspended or deleted tenant (e.g. demo-shop suspended by the
    // production migrate.ts step or by admin action) can never fall back to
    // the fixture.
    if (!this.dataSource) {
      const shop = SHOPS.find((s) => s.slug === slug);
      if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
      return shop;
    }
    const rows: {
      id: string;
      slug: string;
      name: string;
      settings: { city?: string; description?: string; categories?: string[]; delivery_note?: string } | null;
      tax_classes: TaxClassConfig[] | null;
    }[] = await this.dataSource.query(
      "SELECT id::text AS id, slug, name, settings, tax_classes FROM tenants WHERE slug = $1 AND status = 'approved' AND deleted_at IS NULL",
      [slug]
    );
    if (rows.length === 0) throw new HttpException('SHOP_NOT_FOUND', 404);
    const s = rows[0].settings ?? {};
    return {
      tenantId: rows[0].id,
      slug: rows[0].slug,
      name: rows[0].name,
      city: s.city,
      description: s.description,
      categories: s.categories ?? [],
      deliveryNote: s.delivery_note,
      taxClasses: Array.isArray(rows[0].tax_classes) ? rows[0].tax_classes : undefined
    };
  }

  private async assertTenantActive(tenantId: string): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    const runner = getTxEntityManager() ?? this.dataSource;
    const rows: { status: string; deleted_at: Date | null }[] = await runner.query(
      'SELECT status::text AS status, deleted_at FROM tenants WHERE id = $1 LIMIT 1',
      [tenantId]
    );
    if (rows.length === 0 || rows[0].status !== 'approved' || rows[0].deleted_at !== null) {
      throw new HttpException(
        { code: 'TENANT_SUSPENDED', message: 'This shop is currently unavailable' },
        403
      );
    }
  }

  async resolveShopTenantId(slug: string): Promise<string> {
    const shop = await this.resolveShop(slug);
    return shop.tenantId;
  }

  /**
   * SYS2-storefront-SF-001 support: public, read-only probe for one checkout
   * idempotency key. A storefront client whose checkout response was lost
   * (network drop / tab closed) can ask whether the key already committed
   * before deciding to re-submit. Selecting the shop by slug scopes the lookup
   * to that tenant; the key itself is an unguessable client-generated token,
   * so no session is required (same posture as the other /s/:slug routes).
   */
  async checkoutStatus(
    slug: string,
    key: string
  ): Promise<{ status: 'completed' | 'in_progress' | 'not_found'; completed: boolean; receipt: unknown }> {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) {
      throw new HttpException(
        { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Idempotency key is not a valid token' },
        400
      );
    }
    const shop = await this.resolveShop(slug);
    if (this.orders.getCheckoutStatus) {
      const res = await this.orders.getCheckoutStatus(shop.tenantId, key);
      return { status: res.status, completed: res.status === 'completed', receipt: res.response ?? null };
    }
    const replay = await this.orders.getCheckoutReplay(shop.tenantId, key);
    return {
      status: replay ? 'completed' : 'not_found',
      completed: Boolean(replay),
      receipt: replay ?? null
    };
  }

  // F-01: Do not leak internal `tenantId` UUID on the public GET /s/:slug response.
  async shopInfo(slug: string): Promise<unknown> {
    const { tenantId, taxClasses, ...publicShop } = await this.resolveShop(slug);
    await this.assertTenantActive(tenantId);
    const [featuredRes, dbCategories] = await Promise.all([
      this.catalog.listProducts(tenantId, { status: 'active', page: 1, pageSize: 6 }),
      this.catalog.listCategories(tenantId).catch(() => [])
    ]);
    const featured = featuredRes.data.slice(0, 6);
    // SYS-API-001: expose the tenant's loyalty economics so the storefront
    // redemption preview mirrors the server rate instead of the legacy
    // constant (same config GET /loyalty returns to the POS).
    const loyalty = await this.loyalty.getConfig(tenantId).catch(() => DEFAULT_LOYALTY_CONFIG);
    return {
      ...publicShop,
      tax_classes: taxClasses ?? [],
      category_items: dbCategories,
      featured,
      loyalty: {
        enabled: loyalty.enabled,
        earnDivisorPaisa: loyalty.earnDivisorPaisa,
        paisaPerPoint: loyalty.paisaPerPoint
      }
    };
  }

  // FR-STF-002 / F-47 / F-048: public catalog with search and category filters; only active products are visible.
  async products(slug: string, filters: { search?: string; category?: string; page?: string; page_size?: string }): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    await this.assertTenantActive(shop.tenantId);
    const rawSize = Number(filters.page_size);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const rawPage = Number(filters.page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const result = await this.catalog.listProducts(shop.tenantId, {
      search: filters.search,
      category: filters.category,
      status: 'active',
      page: p,
      pageSize: size
    });
    return {
      data: result.data,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  // P4-M04: Fetch a single active product on a shop so deep links (?product=<id>) always resolve even beyond page 1.
  async product(slug: string, productId: string): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    await this.assertTenantActive(shop.tenantId);
    const p = await this.catalog.findProduct(shop.tenantId, productId);
    if (!p || p.status !== 'active') throw new HttpException('PRODUCT_NOT_FOUND', 404);
    return p;
  }

  // cms-012 (4.24): shared pricing path for cart/quote and checkout — per-line
  // live variant lookup (set-based, PERF-004), active-only gate, and unified
  // totals math. Deliberately does NOT 409 on insufficient stock: the quote
  // previews stock for the qty stepper, and enforcement stays at checkout.
  private async priceLines(
    shop: ShopInfo,
    items: { variantId: string; qty: number }[]
  ): Promise<{
    lines: { variantId: string; name: string; sku: string; qty: number; unitPricePaisa: number; taxClass: string; stock: number }[];
    lineTotals: { variantId: string; discountPaisa: number; taxPaisa: number }[];
    subtotalPaisa: number;
    taxPaisa: number;
    taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[];
  }> {
    // PERF-004: one batch lookup for the whole cart (map keys are lowercased
    // by the repository, so client-cased ids match).
    const lookups = await this.catalog.findVariantsForCheckout(
      shop.tenantId,
      items.map((i) => i.variantId)
    );
    const lines = [];
    for (const item of items) {
      const lookup = lookups.get(item.variantId.toLowerCase());
      if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);
      // F-22: Draft or archived products cannot be purchased via storefront checkout.
      if (lookup.product.status !== 'active') {
        throw new HttpException(
          { code: 'PRODUCT_UNAVAILABLE', message: lookup.product.name + ' is not available for purchase' },
          409
        );
      }
      lines.push({
        variantId: lookup.variant.id,
        name: lookup.product.name,
        sku: lookup.variant.sku,
        qty: item.qty,
        unitPricePaisa: lookup.variant.pricePaisa,
        taxClass: lookup.product.taxClass,
        stock: lookup.variant.stock
      });
    }
    const calculated = calculateOrderTotals(
      lines.map((l) => ({ variantId: l.variantId, qty: l.qty, unitPricePaisa: l.unitPricePaisa, taxClass: l.taxClass })),
      shop.taxClasses,
      null
    );
    return {
      lines,
      lineTotals: calculated.lines.map((l) => ({ variantId: l.variantId ?? '', discountPaisa: l.discountPaisa, taxPaisa: l.taxPaisa })),
      subtotalPaisa: calculated.subtotalPaisa,
      taxPaisa: calculated.taxPaisa,
      taxBreakdown: calculated.taxBreakdown.map((t) => ({ taxClass: t.taxClass, rateBps: t.rateBps, amountPaisa: t.amountPaisa }))
    };
  }

  // cms-012 (4.24): read-only cart quote — exact totals checkout will charge,
  // per-line stock for the qty stepper; no persistence, no stock side effects.
  async cartQuote(
    slug: string,
    input: { items: { variantId: string; qty: number }[]; zoneId?: string }
  ): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    await this.assertTenantActive(shop.tenantId);
    if (input.items.length === 0) throw new HttpException('CART_EMPTY', 400);
    const priced = await this.priceLines(shop, input.items);
    let shippingPaisa = 0;
    if (input.zoneId !== undefined) {
      if (!input.zoneId.trim()) {
        throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Delivery zone not found' }, 400);
      }
      const zone = await this.shipping.findZone(shop.tenantId, input.zoneId);
      if (!zone || !zone.active) {
        throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Delivery zone not found' }, 400);
      }
      if (!(zone.freeAbovePaisa && priced.subtotalPaisa >= zone.freeAbovePaisa)) {
        shippingPaisa = zone.chargePaisa;
      }
    }
    return {
      lines: priced.lines,
      subtotalPaisa: priced.subtotalPaisa,
      taxPaisa: priced.taxPaisa,
      shippingPaisa,
      totalPaisa: priced.subtotalPaisa + priced.taxPaisa + shippingPaisa,
      taxBreakdown: priced.taxBreakdown
    };
  }

  // FR-STF-004: guest/registered checkout, COD only (prepaid removed from the contract, cs-11).
  async checkout(
    slug: string,
    input: {
      customer: { name: string; phone: string; address: string };
      payment: 'cod'; // cs-11: prepaid removed from the contract
      items: { variantId: string; qty: number }[];
      zoneId?: string;
      redeemPoints?: number;
      authorization?: string;
      // cms-012 (4.24): expected pre-loyalty grand total from /cart/quote.
      expectedTotalPaisa?: number;
    },
    idempotencyKey?: string
  ): Promise<unknown> {
    const shop = await this.resolveShop(slug);
    await this.assertTenantActive(shop.tenantId);

    // F-40: Aggregate duplicate variantId entries so stock validation cannot be bypassed
    // by splitting quantities across multiple lines.
    const mergedItems = new Map<string, number>();
    for (const item of input.items) {
      mergedItems.set(item.variantId, (mergedItems.get(item.variantId) ?? 0) + item.qty);
    }

    const normalizedPhone = normalizePhone(input.customer.phone);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          slug,
          payment: input.payment,
          zoneId: input.zoneId ?? null,
          phone: normalizedPhone,
          redeemPoints: input.redeemPoints ?? 0,
          items: [...mergedItems.entries()].sort((a, b) => a[0].localeCompare(b[0]))
        })
      )
      .digest('hex');

    if (idempotencyKey) {
      try {
        const existing = await this.orders.getCheckoutReplay(shop.tenantId, idempotencyKey, requestHash);
        if (existing) return existing;
      } catch (err) {
        if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
          throw new HttpException(
            { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different checkout payload' },
            409
          );
        }
        throw err;
      }
    }

    // SYS-DB-007: storefront sales are blocked once the shop's paid period
    // ends (a future-end cancelled subscription still counts as paid-through).
    // After the idempotency replay so committed orders always replay.
    await assertSubscriptionActive(this.dataSource, shop.tenantId);

    // cms-012 (4.24) + PERF-004: pricing via the shared quote path (one batch
    // variant lookup), then stock enforcement, then the order line mapping.
    const priced = await this.priceLines(
      shop,
      [...mergedItems.entries()].map(([variantId, qty]) => ({ variantId, qty }))
    );
    for (const l of priced.lines) {
      if (l.stock < l.qty) {
        throw new HttpException(
          { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock for ' + l.sku },
          409
        );
      }
    }
    const subtotalPaisa = priced.subtotalPaisa;
    const taxPaisa = priced.taxPaisa;
    const lines: OrderLineRecord[] = priced.lines.map((l, idx) => ({
      variantId: l.variantId,
      name: l.name,
      sku: l.sku,
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      discountPaisa: priced.lineTotals[idx]?.discountPaisa ?? 0,
      taxPaisa: priced.lineTotals[idx]?.taxPaisa ?? 0,
      status: 'deducted' as const,
      returnedQty: 0
    }));
    const taxBreakdown = priced.taxBreakdown;

    let shippingPaisa = 0;
    if (input.zoneId !== undefined) {
      if (!input.zoneId.trim()) {
        throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Delivery zone not found' }, 400);
      }
      const zone = await this.shipping.findZone(shop.tenantId, input.zoneId);
      if (!zone || !zone.active) {
        throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Delivery zone not found' }, 400);
      }
      if (!(zone.freeAbovePaisa && subtotalPaisa >= zone.freeAbovePaisa)) {
        shippingPaisa = zone.chargePaisa;
      }
    }

    const totalPaisa = subtotalPaisa + taxPaisa + shippingPaisa;
    // cms-012 (4.24): the page quotes before submit and sends the expected
    // pre-loyalty total; a price/shipping change since the quote rejects with
    // a fresh quote so the customer re-confirms instead of being charged a
    // different total than the button promised. Before uow.run(), so no
    // transaction starts and the idempotency key stays retry-able.
    if (input.expectedTotalPaisa !== undefined && input.expectedTotalPaisa !== totalPaisa) {
      throw new HttpException(
        {
          code: 'PRICE_CHANGED',
          message: 'Prices changed since your cart was quoted. Please review the updated total.',
          quote: {
            lines: priced.lines,
            subtotalPaisa,
            taxPaisa,
            shippingPaisa,
            totalPaisa,
            taxBreakdown
          }
        },
        409
      );
    }
    const now = new Date().toISOString();
    // Unguessable public tracking token (migration 035): lets the customer
    // track without exposing phone+number in the URL.
    const trackingToken = randomBytes(16).toString('hex');
    // loy-04: generated up front so the loyalty redemption ledger entry is
    // keyed by the order id — cancel/void/return reversal paths credit points
    // back idempotently per refId == order.id.
    const orderId = randomUUID();

    let result: unknown;
    // AUD-C1-012: track claim OWNERSHIP — release in the catch only when this
    // request acquired the claim; a foreign claim (IDEMPOTENCY_KEY_REUSED from
    // a concurrent same-key/different-payload checkout) must survive so the
    // original order keeps its replay protection.
    let ownedClaim = false;
    try {
      result = await this.uow.run(async () => {
        if (idempotencyKey) {
          ownedClaim = await this.ordersService.tryClaimCheckout(shop.tenantId, idempotencyKey, requestHash);
          if (!ownedClaim) {
            const replay = await this.orders.getCheckoutReplay(shop.tenantId, idempotencyKey, requestHash);
            // cs-09: new rows store camelCase; rows written before the rename
            // still carry the old snake_case keys (single-use per checkout, so
            // pre-deploy keys drain naturally — no migration).
            if (replay) {
              return replay as {
                order: unknown;
                invoice?: unknown;
                track_url?: string;
                trackingToken?: string;
                trackUrl?: string;
              };
            }
            throw new HttpException(
              { code: 'CHECKOUT_IN_PROGRESS', message: 'A checkout with this idempotency key is already in progress' },
              409
            );
          }
        }
        // ARCH-011 (6.4): reservation through the catalog domain facade —
        // one batch validation SELECT + one guarded batch stock deduction
        // (PERF-004), same 409 codes/messages as the pre-quote stock guard.
        await this.catalogService.reserveForCheckout(
          shop.tenantId,
          priced.lines.map((l) => ({ variantId: l.variantId, qty: l.qty, sku: l.sku })),
          orderId,
          'customer',
          'storefront checkout'
        );
        await this.customers.upsertByPhone(shop.tenantId, {
          phone: normalizedPhone,
          name: input.customer.name,
          address: input.customer.address
        });

        // loy-04: loyalty redemption (FR-CRM-005) — same balance check, cap
        // and ledger semantics as PosService.checkout. Runs inside the UoW so
        // the point spend commits or rolls back with the order.
        // Review fix (#8): redemption is AUTHENTICATED — the caller must hold
        // a valid customer session whose profile phone matches the order
        // phone, so a guest cannot spend another customer's points.
        let finalTotalPaisa = totalPaisa;
        let loyaltyRedeemedPaisa = 0;
        // SYS-API-002: exact points spent, persisted for rate-change-safe reversals.
        let loyaltyRedeemedPoints = 0;
        const redeemPoints = Math.max(0, Math.floor(input.redeemPoints ?? 0));
        if (redeemPoints > 0) {
          // Review fix (#8): redemption requires the verified customer
          // session — the JWT resolves the phone authoritatively (401 on
          // missing/invalid), and it must match the order phone so a guest
          // cannot spend another customer's points by supplying their number.
          const tokenIdentity = this.resolveCustomerToken(input.authorization);
          // SYS3-SEC-001: the token's tenant must match the shop being checked
          // out, not just the phone. A customer session minted for shop A
          // must not redeem points at shop B (points are per-tenant).
          if (tokenIdentity.tenantId !== shop.tenantId) {
            throw new HttpException(
              { code: 'CUSTOMER_AUTH_REQUIRED', message: 'Redeeming loyalty points requires a customer session for this shop' },
              401
            );
          }
          if (normalizePhone(tokenIdentity.phone) !== normalizedPhone) {
            throw new HttpException(
              { code: 'CUSTOMER_AUTH_REQUIRED', message: 'Redeeming loyalty points requires the verified customer session for this phone' },
              401
            );
          }
          // SYS-API-001: per-tenant economics — mirror PosService.checkout.
          // A disabled program is rejected as 400 LOYALTY_DISABLED BEFORE any
          // balance lookup, exactly like the POS edge.
          const loyaltyCfg = await this.loyalty.getConfig(shop.tenantId);
          if (!loyaltyCfg.enabled) {
            throw new HttpException(
              { code: 'LOYALTY_DISABLED', message: 'Loyalty program is disabled for this shop' },
              400
            );
          }
          try {
            const currentPoints = await this.loyalty.balance(shop.tenantId, normalizedPhone);
            if (currentPoints < redeemPoints) {
              throw new HttpException(
                { code: 'INSUFFICIENT_POINTS', message: 'Not enough loyalty points to redeem ' + redeemPoints },
                409
              );
            }
            // F-005: cap at the order total so excess points are never burned.
            const maxNeededPoints = Math.ceil(totalPaisa / loyaltyCfg.paisaPerPoint);
            const effectivePoints = Math.min(redeemPoints, maxNeededPoints);
            if (effectivePoints > 0) {
              await this.loyalty.redeem(shop.tenantId, normalizedPhone, effectivePoints, 'redeem_order', orderId);
            }
            loyaltyRedeemedPaisa = Math.min(totalPaisa, effectivePoints * loyaltyCfg.paisaPerPoint);
            loyaltyRedeemedPoints = effectivePoints;
            finalTotalPaisa = Math.max(0, totalPaisa - loyaltyRedeemedPaisa);
          } catch (err) {
            // Review fix (#10): the repository-level guard raises plain errors
            // (e.g. loyalty disabled / insufficient balance at the ledger) —
            // map them to the documented status codes instead of a 500.
            if (err instanceof HttpException) throw err;
            const message = err instanceof Error ? err.message : String(err);
            if (message.includes('LOYALTY_DISABLED')) {
              throw new HttpException(
                { code: 'LOYALTY_DISABLED', message: 'Loyalty program is disabled for this shop' },
                400
              );
            }
            if (message.includes('INSUFFICIENT_POINTS')) {
              throw new HttpException(
                { code: 'INSUFFICIENT_POINTS', message: 'Not enough loyalty points to redeem ' + redeemPoints },
                409
              );
            }
            throw err;
          }
        }

        // F-017: COD orders record spend when payment is collected on delivery
        // (codDelivered / verifyPickup); cs-11 removed the prepaid branch.
        await this.customers.touchOnOrder(shop.tenantId, normalizedPhone, 0);

        // F-27: COD orders earn points when payment is collected at delivery
        // (ShippingService.codDelivered); the prepaid immediate-earn branch
        // left with the prepaid contract (cs-11).

        // ARCH-011 (6.4): document writes through the orders domain facade —
        // order (sequence allocated at insert), loyalty linkage and the sale
        // invoice (F-017: storefront orders get an invoice so GET
        // /orders/:id/invoice and return workflows behave like POS orders).
        const { order: created, invoice } = await this.ordersService.fulfillCheckout(shop.tenantId, {
          id: orderId,
          source: 'storefront',
          status: 'pending',
          trackingToken: trackingToken,
          customerSnapshot: {
            name: input.customer.name,
            phone: normalizedPhone,
            address: input.customer.address
          },
          subtotalPaisa,
          // loy-04: the loyalty discount keeps subtotal + tax + shipping -
          // discount = total, mirroring PosService.checkout's orderDiscountPaisa.
          discountPaisa: loyaltyRedeemedPaisa,
          taxPaisa,
          shippingPaisa,
          totalPaisa: finalTotalPaisa,
          paidPaisa: 0,
          codFlag: true,
          payments: [],
          items: lines,
          timeline: [{ status: 'pending', at: now, by: 'customer' }],
          createdAt: now,
          loyaltyRedeemedPaisa,
          loyaltyRedeemedPoints,
          taxBreakdown
        });
        // cs-11: COD orders have no payment lines, so there is nothing to
        // attach the invoice to (the prepaid branch left with the contract).

        // F-35: Emit order.created webhook and order_placed notification atomically inside UoW.
        await this.webhooks.dispatch(shop.tenantId, 'order.created', {
          order: created.number,
          total_paisa: created.totalPaisa
        });
        await this.notifications.send({
          tenantId: shop.tenantId,
          channel: 'sms',
          template: 'order_placed',
          recipient: normalizedPhone,
          payload: {
            order: created.number,
            total: created.totalPaisa,
            // SYS3-WEB-004: full customer-facing tracking link (the
            // notification may travel over SMS, where relative paths are
            // useless). PUBLIC_SITE_URL is documented in both env templates.
            track: (process.env.PUBLIC_SITE_URL ?? '') + '/track?t=' + trackingToken
          }
        });
        // E12: mirror the confirmation into the customer's in-app inbox so the
        // order is visible without SMS delivery (same template/payload —
        // SYS3-WEB-004: the in_app copy carries the SAME tracking link as
        // the SMS, never a dangling 'Track: ' placeholder).
        await this.notifications.send({
          tenantId: shop.tenantId,
          channel: 'in_app',
          template: 'order_placed',
          recipient: normalizedPhone,
          payload: {
            order: created.number,
            total: created.totalPaisa,
            track: (process.env.PUBLIC_SITE_URL ?? '') + '/track?t=' + trackingToken
          }
        });

        const response = {
          order: created,
          invoice,
          trackingToken,
          // SYS3-WEB-004: repoint the legacy trackUrl at the customer-facing
          // storefront page (the by-token API path remains for TrackForm).
          trackUrl: '/track?t=' + encodeURIComponent(trackingToken)
        };
        if (idempotencyKey) {
          await this.ordersService.completeCheckout(shop.tenantId, idempotencyKey, created.number, response, requestHash);
        }
        return response;
      });
    } catch (err) {
      // AUD-C1-012: release only a claim this request owned.
      if (idempotencyKey && ownedClaim) {
        await this.ordersService.releaseCheckout(shop.tenantId, idempotencyKey);
      }
      if (err instanceof HttpException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'IDEMPOTENCY_KEY_REUSED') {
        throw new HttpException(
          { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different checkout payload' },
          409
        );
      }
      if (msg === 'STOCK_INSUFFICIENT') {
        throw new HttpException({ code: 'STOCK_INSUFFICIENT', message: 'Not enough stock' }, 409);
      }
      throw err;
    }

    return result;
  }

  // cs-09: public wire format is camelCase (Database-Schema.md: 'snake_case in DB,
  // camelCase in API/TS'). The SQL row stays snake_case; only the JSON is mapped.
  private mapPublicItem(row: {
    order_item_id: string;
    name: string;
    sku: string;
    qty: number;
    unit_price_paisa: number;
    returned_qty: number;
    pending_qty: number;
    request_id: string | null;
    request_status: string | null;
    rejection_note: string | null;
  }) {
    return {
      orderItemId: row.order_item_id,
      name: row.name,
      sku: row.sku,
      qty: Number(row.qty),
      unitPricePaisa: Number(row.unit_price_paisa),
      returnedQty: Number(row.returned_qty),
      pendingQty: Number(row.pending_qty),
      requestId: row.request_id ?? null,
      requestStatus: row.request_status ?? null,
      rejectionNote: row.rejection_note ?? null
    };
  }

  // FR-STF-005 / F-019 / F-030: public tracking by order number + phone (+ optional shop slug).
  async track(orderNumber: string, phone?: string, slug?: string): Promise<unknown> {
    if (!phone) throw new HttpException('PHONE_REQUIRED', 400);
    const normPhone = normalizePhone(phone);
    const order = await this.orders.findOrderPublic(orderNumber, normPhone, slug);
    if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);
    let items: unknown[] = [];
    if (this.dataSource) {
      items = await this.dataSource.query('SELECT * FROM public_order_items($1, $2, $3)', [
        orderNumber,
        normPhone,
        slug ?? null
      ]);
    }
    const deliveredAt = order.deliveredAt ?? null;
    const withinWindow =
      !deliveredAt || Date.now() - new Date(deliveredAt).getTime() <= 7 * 24 * 3600 * 1000;
    const returnEligible = order.status === 'delivered' && withinWindow;
    return {
      number: order.number,
      status: order.status,
      timeline: order.timeline.map((t) => ({ status: t.status, at: t.at })),
      trackingNo: order.trackingNo ?? null,
      deliveredAt: deliveredAt,
      returnEligible: returnEligible,
      items: items.map((i) => this.mapPublicItem(i as Parameters<typeof this.mapPublicItem>[0]))
    };
  }

  // F-035-TOKEN: public tracking by the unguessable per-order token — no phone
  // or order number in the URL, so links cannot be enumerated.
  async trackByToken(token: string): Promise<unknown> {
    if (!this.dataSource?.isInitialized) throw new HttpException('ORDER_NOT_FOUND', 404);
    const rows: {
      id: string;
      tenant_id: string;
      number: string;
      status: string;
      timeline: { status: string; at: string; by: string }[] | null;
      tracking_no: string | null;
      delivered_at: string | Date | null;
      phone: string | null;
      slug: string | null;
    }[] = await this.dataSource.query('SELECT * FROM order_public_lookup_by_token($1)', [
      token
    ]);
    if (!rows.length) throw new HttpException('ORDER_NOT_FOUND', 404);
    const o = rows[0];
    const items = (await this.dataSource.query('SELECT * FROM public_order_items($1, $2, $3)', [
      o.number,
      o.phone ?? '',
      o.slug ?? null
    ])) as Parameters<typeof this.mapPublicItem>[0][];
    const deliveredAt = o.delivered_at ? new Date(o.delivered_at).toISOString() : null;
    const withinWindow =
      !deliveredAt || Date.now() - new Date(deliveredAt).getTime() <= 7 * 24 * 3600 * 1000;
    const returnEligible = o.status === 'delivered' && withinWindow;
    return {
      number: o.number,
      status: o.status,
      timeline: (o.timeline ?? []).map((t) => ({ status: t.status, at: t.at })),
      trackingNo: o.tracking_no ?? null,
      deliveredAt: deliveredAt,
      returnEligible: returnEligible,
      items: items.map((i) => this.mapPublicItem(i as Parameters<typeof this.mapPublicItem>[0]))
    };
  }

  // FR-ORD-008 / F-26 / F-019: customer return request via hardened public_create_return_request.
  async createReturn(input: {
    orderNumber: string;
    phone: string;
    orderItemId: string;
    qty: number;
    reason: string;
    slug?: string;
  }): Promise<unknown> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const normPhone = normalizePhone(input.phone);
    const rows: { result: { ok: boolean; id?: string; code?: string } }[] = await this.dataSource.query(
      'SELECT public_create_return_request($1, $2, $3, $4, $5, $6) AS result',
      [input.orderNumber, normPhone, input.orderItemId, input.qty, input.reason, input.slug ?? null]
    );
    const result = rows[0]?.result ?? { ok: false, code: 'FAILED' };
    if (!result.ok) throw this.returnError(result.code ?? 'FAILED');
    return { ok: true, id: result.id };
  }

  // cms-002: token-scoped return request — the /track?t= flow never collects
  // the customer's phone, so the order (and the phone stored on the request
  // row) is resolved from the unguessable tracking token, not number+phone.
  async createReturnByToken(
    token: string,
    input: { orderItemId: string; qty: number; reason: string }
  ): Promise<unknown> {
    if (!this.dataSource?.isInitialized) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const rows: { result: { ok: boolean; id?: string; code?: string } }[] = await this.dataSource.query(
      'SELECT public_create_return_request_by_token($1, $2, $3, $4) AS result',
      [token, input.orderItemId, input.qty, input.reason]
    );
    const result = rows[0]?.result ?? { ok: false, code: 'FAILED' };
    if (!result.ok) throw this.returnError(result.code ?? 'FAILED');
    return { ok: true, id: result.id };
  }

  private returnError(code: string): HttpException {
    if (code === 'ORDER_NOT_FOUND') return new HttpException({ code, message: 'Order not found' }, 404);
    if (code === 'ITEM_NOT_IN_ORDER') return new HttpException({ code, message: 'Item does not belong to this order' }, 400);
    if (code === 'PENDING_EXISTS') return new HttpException({ code, message: 'A return request is already pending for this item' }, 409);
    if (code === 'QTY_EXCEEDS' || code === 'INVALID_QTY') {
      return new HttpException({ code, message: 'Return quantity exceeds the sold quantity' }, 400);
    }
    if (code === 'SLUG_REQUIRED') {
      return new HttpException({ code, message: 'Shop slug is required to disambiguate this order number' }, 400);
    }
    if (code === 'ORDER_CANCELLED' || code === 'ORDER_NOT_ELIGIBLE') {
      return new HttpException({ code, message: 'Order must be delivered before requesting a return' }, 409);
    }
    if (code === 'RETURN_WINDOW_EXPIRED') return new HttpException({ code, message: 'The 7-day return window has expired' }, 400);
    return new HttpException({ code, message: 'Return request failed' }, 400);
  }

  // E14 (CM-076): resolve the caller identity for public dispute/content-report
  // endpoints. A customer session token wins; otherwise an optional body phone
  // (guest flow). The reporter_user_id FK is filled when a users row matches
  // the phone (NULL otherwise — anonymous reporters are allowed).
  private async resolveCallerIdentity(
    authorization?: string,
    bodyPhone?: string
  ): Promise<{ phone: string; reporterUserId: string | null } | null> {
    let phone: string | undefined;
    if (authorization) {
      // Invalid or non-customer tokens are rejected (401) rather than silently
      // downgraded to anonymous.
      phone = this.resolveCustomerToken(authorization).phone;
    }
    const normalized = phone ?? (bodyPhone ? normalizePhone(bodyPhone) : '');
    if (!normalized) return null;
    if (!this.dataSource?.isInitialized) return { phone: normalized, reporterUserId: null };
    const rows: { id: string }[] = await this.dataSource.query(
      'SELECT id::text AS id FROM users WHERE normalize_pk_phone(phone) = normalize_pk_phone($1) LIMIT 1',
      [normalized]
    );
    return { phone: normalized, reporterUserId: rows[0]?.id ?? null };
  }

  // E14 (CM-076): customer order dispute. Public endpoint (no tenant context):
  // the order is resolved by number + caller phone exactly like tracking and
  // return requests, the tenant is taken from the order itself, and duplicate
  // open disputes for the same order + reporter are rejected with 409.
  async createDispute(
    input: { orderNumber: string; reason: string; phone?: string; slug?: string },
    authorization?: string
  ): Promise<{ id: string; order_number: string; status: string }> {
    if (!this.dataSource?.isInitialized) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const orderNumber = input.orderNumber.trim();
    const reason = input.reason.trim();
    if (!orderNumber || !reason) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'order_number and reason are required' },
        400
      );
    }
    const identity = await this.resolveCallerIdentity(authorization, input.phone);
    if (!identity) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'Customer phone or session is required' },
        400
      );
    }
    const order = await this.orders.findOrderPublic(
      orderNumber,
      identity.phone,
      input.slug?.trim() || undefined
    );
    if (!order) throw new HttpException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' }, 404);

    const existing: { id: string }[] = await this.dataSource.query(
      `SELECT id::text AS id
         FROM reports
        WHERE kind = 'dispute' AND target_type = 'order' AND target_id = $1 AND status = 'open'
          AND tenant_id = $2 AND reporter_user_id IS NOT DISTINCT FROM $3
        LIMIT 1`,
      [order.number, order.tenantId, identity.reporterUserId]
    );
    if (existing.length > 0) {
      throw new HttpException(
        { code: 'DISPUTE_EXISTS', message: 'An open dispute already exists for this order' },
        409
      );
    }

    let raw: any;
    try {
      raw = await this.dataSource.query(
        `INSERT INTO reports (tenant_id, reporter_user_id, reporter_phone, kind, target_type, target_id, reason)
         VALUES ($1, $2, $3, 'dispute', 'order', $4, $5)
         RETURNING id::text AS id`,
        [order.tenantId, identity.reporterUserId, identity.phone, order.number, reason]
      );
    } catch (err) {
      if (this.isDisputeDedupeViolation(err)) {
        throw new HttpException(
          { code: 'DISPUTE_EXISTS', message: 'An open dispute already exists for this order' },
          409
        );
      }
      throw err;
    }
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    const id = rows?.[0]?.id as string | undefined;
    if (!id) throw new HttpException('DISPUTE_FAILED', 500);
    return { id, order_number: order.number, status: 'open' };
  }

  // DB-017: the SELECT above is the friendly fast path; this backstop maps
  // the unique-index violation (047_reports_dispute_dedupe) when two
  // concurrent submits both pass the SELECT.
  private isDisputeDedupeViolation(err: unknown): boolean {
    const driver = (err as { driverError?: { code?: string; constraint?: string; detail?: string } })?.driverError;
    return (
      driver?.code === '23505' &&
      (driver.constraint === 'reports_one_open_dispute_uniq' ||
        /reports_one_open_dispute_uniq/.test(driver.detail ?? ''))
    );
  }

  // E14 (CM-077): public content report for a shop or product. Target identity
  // is validated server-side (404 TARGET_NOT_FOUND); anonymous reporters are
  // allowed and keep reporter_user_id NULL.
  async createContentReport(
    input: { targetType: 'shop' | 'product'; targetId: string; reason: string },
    authorization?: string
  ): Promise<{ id: string; target_type: string; target_id: string; status: string }> {
    if (!this.dataSource?.isInitialized) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const targetId = input.targetId.trim();
    const reason = input.reason.trim();
    if (!targetId || !reason) {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'target_id and reason are required' },
        400
      );
    }
    const identity = await this.resolveCallerIdentity(authorization);
    const reporterUserId = identity?.reporterUserId ?? null;

    let tenantId: string | null = null;
    if (input.targetType === 'shop') {
      const rows: { id: string }[] = await this.dataSource.query(
        'SELECT id::text AS id FROM tenants WHERE slug = $1 LIMIT 1',
        [targetId]
      );
      tenantId = rows[0]?.id ?? null;
    } else {
      // Products are RLS-protected and the storefront has no tenant context,
      // so the tenant resolves through the SECURITY DEFINER function from
      // migration 030.
      const rows: { tenant_id: string | null }[] = await this.dataSource.query(
        'SELECT public_lookup_product_tenant($1::uuid) AS tenant_id',
        [targetId]
      );
      tenantId = rows[0]?.tenant_id ?? null;
    }
    if (!tenantId) {
      throw new HttpException({ code: 'TARGET_NOT_FOUND', message: 'Reported target not found' }, 404);
    }

    const raw = await this.dataSource.query(
      `INSERT INTO reports (tenant_id, reporter_user_id, reporter_phone, kind, target_type, target_id, reason)
       VALUES ($1, $2, $3, 'content', $4, $5, $6)
       RETURNING id::text AS id`,
      [tenantId, reporterUserId, identity?.phone ?? null, input.targetType, targetId, reason]
    );
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    const id = rows?.[0]?.id as string | undefined;
    if (!id) throw new HttpException('REPORT_FAILED', 500);
    return { id, target_type: input.targetType, target_id: targetId, status: 'open' };
  }

  // FR-STF-006 / F-061: customer account session — OTP scoped to the shop slug with canonical phone.
  async customerOtpRequest(slug: string, phone: string): Promise<{ expires_in: number; dev_code?: string }> {
    const shop = await this.resolveShop(slug);
    const normPhone = normalizePhone(phone);
    const r = await this.otp.request(normPhone, 'customer:' + shop.tenantId);
    return { expires_in: r.expiresIn, dev_code: r.devCode };
  }

  async customerOtpVerify(
    slug: string,
    phone: string,
    code: string
  ): Promise<{ access_token: string; user: Record<string, unknown> }> {
    const shop = await this.resolveShop(slug);
    const normPhone = normalizePhone(phone);
    if (!(await this.otp.verify(normPhone, 'customer:' + shop.tenantId, code))) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired code' }, 401);
    }
    const payload: Record<string, unknown> = {
      sub: normPhone,
      phone: normPhone,
      role: 'customer',
      customer: true,
      tenant_id: shop.tenantId
    };
    return {
      access_token: this.jwt.sign(payload),
      user: { id: normPhone, phone: normPhone, name: '', email: null, locale: 'en' }
    };
  }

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
    return { tenantId: String(payload.tenant_id), phone: normalizePhone(String(payload.sub)) };
  }

  private async mePayload(tenantId: string, phone: string): Promise<unknown> {
    if (!this.dataSource) {
      return { profile: { phone, name: '', addresses: [], email: null, city: null, loyaltyBalance: 0 }, orders: [], returns: [] };
    }
    // F-012: tenant status is enforced once per request by each caller
    // (customerMe / customerPatchAddresses / customerPatchProfile) before any
    // mutation; re-checking here doubled the guard per request (PERF-015).
    return withRead(this.dataSource, tenantId, async (em) => {
      const rawOrders: {
        number: string;
        status: string;
        total_paisa: number;
        cod_flag: boolean;
        created_at: string;
        customer_name: string | null;
        // F-035-TOKEN / SEC-008: lets the account page link to /track?t=<token>.
        // NULL for legacy POS orders (migration 035 backfills storefront only).
        tracking_token: string | null;
        timeline: { status: string; at: string; by?: string }[] | null;
      }[] = await em.query(
        // PERF-015: $2 is always normalizePhone() output (resolveCustomerToken
        // normalizes payload.sub); normalize_pk_phone is idempotent on
        // normalized values (053 parity with the TS canonicalizer), so
        // `col = $2 OR normalize_pk_phone(col) = normalize_pk_phone($2)` is
        // exactly equivalent to the single index-servable expression below
        // (054_phone_expression_indexes).
        `SELECT number, status, total_paisa, cod_flag, created_at::text AS created_at,
                customer_snapshot->>'name' AS customer_name, tracking_token, timeline
           FROM orders
          WHERE tenant_id = $1
            AND normalize_pk_phone(customer_snapshot->>'phone') = $2
          ORDER BY created_at DESC
          LIMIT 50`,
        [tenantId, phone]
      );
      // F-43: Strip internal staff `by` identifier from customer-facing timeline.
      // cs-09: map SQL rows to the camelCase public wire format explicitly.
      const orders = rawOrders.map((o) => ({
        number: o.number,
        status: o.status,
        totalPaisa: Number(o.total_paisa),
        codFlag: o.cod_flag,
        createdAt: o.created_at,
        customerName: o.customer_name ?? null,
        trackingToken: o.tracking_token ?? null,
        timeline: (o.timeline ?? []).map((t) => ({ status: t.status, at: t.at }))
      }));

      const returns = (await em.query(
        `SELECT rr.id::text AS id, rr.status, rr.reason, rr.requested_qty, rr.resolution, rr.rejection_note,
                rr.created_at::text AS created_at, o.number AS order_number,
                i.name_snapshot AS item_name, i.sku_snapshot AS sku
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
           JOIN order_items i ON i.id = rr.order_item_id
          WHERE rr.tenant_id = $1
            AND normalize_pk_phone(rr.customer_phone) = $2
          ORDER BY rr.created_at DESC
          LIMIT 50`,
        [tenantId, phone]
      )) as {
        id: string;
        status: string;
        reason: string;
        requested_qty: number;
        resolution: string | null;
        rejection_note: string | null;
        created_at: string;
        order_number: string;
        item_name: string;
        sku: string;
      }[];
      // cs-09: map SQL rows to the camelCase public wire format.
      const mappedReturns = returns.map((r) => ({
        id: r.id,
        status: r.status,
        reason: r.reason,
        requestedQty: Number(r.requested_qty),
        resolution: r.resolution,
        rejectionNote: r.rejection_note ?? null,
        createdAt: r.created_at,
        orderNumber: r.order_number,
        itemName: r.item_name,
        sku: r.sku
      }));
      const custRows: {
        addresses: string[] | null;
        name: string | null;
        email: string | null;
        city: string | null;
      }[] = await em.query(
        `SELECT addresses, name, email, city FROM customers
          WHERE tenant_id = $1
            AND normalize_pk_phone(phone) = $2
          LIMIT 1`,
        [tenantId, phone]
      );
      const loyaltyBalance = await this.loyalty.balance(tenantId, phone).catch(() => 0);
      const name: string = custRows[0]?.name || orders[0]?.customerName || '';
      return {
        profile: {
          phone,
          name,
          addresses: custRows[0]?.addresses ?? [],
          email: custRows[0]?.email ?? null,
          city: custRows[0]?.city ?? null,
          loyaltyBalance
        },
        orders,
        returns: mappedReturns
      };
    });
  }

  async customerMe(authorization?: string): Promise<unknown> {
    const { tenantId, phone } = this.resolveCustomerToken(authorization);
    await this.assertTenantActive(tenantId);
    return this.mePayload(tenantId, phone);
  }

  async customerPatchAddresses(authorization: string | undefined, addresses: string[]): Promise<unknown> {
    const { tenantId, phone } = this.resolveCustomerToken(authorization);
    await this.assertTenantActive(tenantId);
    const clean = addresses
      .map((a) => a.trim())
      .filter(Boolean)
      .slice(0, 20);
    await this.customers.updateAddresses(tenantId, phone, clean);
    return this.mePayload(tenantId, phone);
  }

  // cus-01 / FR-CRM-001: storefront contact capture (email + city).
  async customerPatchProfile(
    authorization: string | undefined,
    dto: StorefrontProfileDto
  ): Promise<unknown> {
    const { tenantId, phone } = this.resolveCustomerToken(authorization);
    await this.assertTenantActive(tenantId);
    if (dto.email === undefined && dto.city === undefined) {
      throw new HttpException({ code: 'EMPTY_PATCH', message: 'email or city is required' }, 400);
    }
    await this.customers.updateProfile(tenantId, phone, { email: dto.email, city: dto.city });
    return this.mePayload(tenantId, phone);
  }
}
