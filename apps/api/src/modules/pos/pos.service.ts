import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  calculateOrderTotals,
  getPktDayRange,
  normalizePhone,
  TaxClassConfig
} from '@clothmarket/shared';
import { assertSubscriptionActive } from '../../common/billing/subscription-gate';
import {
  prorateLineRefundPaisa,
  RefundAccountingService
} from '../../common/refunds/refund-accounting.service';
import { getTxEntityManager, withTx } from '../../database/tx-context';
import { UnitOfWork } from '../../database/unit-of-work';
import { PinService } from '../auth/pin.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CatalogService } from '../catalog/catalog.service';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository } from '../orders/orders.repository';
import { OrdersService } from '../orders/orders.service';
import { SingleCheckoutDto } from './dto/pos.dto';
import { allocateChange, parseDiscountThresholdPercent, selectApplicableDiscount, type PaymentLine } from './pricing';

interface CartLine {
  variantId: string;
  name: string;
  sku: string;
  taxClass: string;
  qty: number;
  unitPricePaisa: number;
  discountPaisa: number;
}

export interface Cart {
  id: string;
  tenantId: string;
  deviceId: string;
  status: 'open' | 'held' | 'completed' | 'expired';
  lines: CartLine[];
  customerPhone?: string;
  discount?: { type: 'percent' | 'amount'; value: number; reason?: string };
  subtotalPaisa?: number;
  discountPaisa?: number;
  taxPaisa?: number;
  totalPaisa?: number;
  taxBreakdown?: { taxClass: string; rateBps: number; amountPaisa: number }[];
  createdBy: string;
  createdAt: string;
}


// Default tax rates in basis points (17% for std, 0% for textile/zero).
const TAX_RATES_BPS: Record<string, number> = { zero: 0, textile: 0, std: 1700 };

// Same shape check as tenant.middleware.ts: a cartId that cannot be a uuid can
// never match the pos_carts.uuid column, so reject it as a client error before
// issuing the query (keeps the 404 the pre-fix memory fallback produced).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// AUD-C4-014: POS return idempotency request hash. The invoice is normalized
// (trim + uppercase) exactly like the client's persisted return identity and
// findInvoice's lookup, so a casing-different re-entry maps to the SAME key
// and hash and replays the committed return instead of 409'ing and risking a
// double-apply. Items are aggregated/sorted by the caller before hashing.
export function posReturnRequestHash(input: {
  invoiceId: string;
  items: { variantId: string; qty: number; reason?: string | null }[];
  refundMethod: 'cash' | 'original';
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        invoiceId: (input.invoiceId ?? '').trim().toUpperCase(),
        items: input.items.map((i) => ({ variantId: i.variantId, qty: i.qty, reason: i.reason ?? null })),
        refundMethod: input.refundMethod
      })
    )
    .digest('hex');
}

@Injectable()
export class PosService {
  private readonly logger = new Logger(PosService.name);
  private readonly carts = new Map<string, Cart>();

  // ARCH-011 (6.4): repositories are injected for READS only (cart lookups,
  // order/report reads, idempotency replays). Every checkout mutation routes
  // through the domain-service facades — CatalogService.reserveForCheckout
  // (stock guard + deduction) and OrdersService.fulfillCheckout
  // (order/invoice/loyalty/payment writes) plus the claim pass-throughs —
  // so no mutation-path repository call remains in this aggregate.
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly orders: OrdersRepository,
    private readonly uow: UnitOfWork,
    private readonly catalogService: CatalogService,
    private readonly ordersService: OrdersService,
    private readonly notifications: NotificationService,
    private readonly customers: CustomerRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly webhooks: WebhooksService,
    private readonly pin: PinService,
    private readonly refundAccounting: RefundAccountingService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async getTenantTaxClasses(tenantId: string): Promise<TaxClassConfig[] | undefined> {
    if (!this.dataSource?.isInitialized) return undefined;
    try {
      const runner = getTxEntityManager() ?? this.dataSource;
      const rows: { tax_classes: TaxClassConfig[] | null }[] = await runner.query(
        'SELECT tax_classes FROM tenants WHERE id = $1 LIMIT 1',
        [tenantId]
      );
      return Array.isArray(rows[0]?.tax_classes) ? rows[0].tax_classes : undefined;
    } catch {
      return undefined;
    }
  }

  private withComputedTotals(cart: Cart, taxClasses?: TaxClassConfig[]): Cart {
    const { subtotalPaisa, discountPaisa, taxPaisa, totalPaisa, lines, taxBreakdown } = this.totals(cart, taxClasses);
    cart.subtotalPaisa = subtotalPaisa;
    cart.discountPaisa = discountPaisa;
    cart.taxPaisa = taxPaisa;
    cart.totalPaisa = totalPaisa;
    cart.taxBreakdown = taxBreakdown;
    for (let i = 0; i < cart.lines.length && i < lines.length; i++) {
      cart.lines[i].discountPaisa = lines[i].discountPaisa;
    }
    return cart;
  }

  /**
   * Persist a cart. `requireStatuses` is the SYS2-DB-003 mutation guard: cart
   * MUTATION endpoints (add item, discount, customer, hold, resume) must not
   * trust the status their earlier plain SELECT observed. They pass the
   * statuses the transition is legal from; the write is a guarded UPDATE that
   * matches zero rows (-> 409 CART_COMPLETED) once a concurrent checkout has
   * claimed ('completing') or completed the cart. Checkout's own final
   * 'completed' write and cart creation stay unconditional.
   */
  private async saveCartToDb(cart: Cart, opts?: { requireStatuses?: Cart['status'][] }): Promise<void> {
    if (!this.dataSource?.isInitialized) return; // no-DB/dev mode: the in-memory Map is the store
    const requireStatuses = opts?.requireStatuses;
    try {
      await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', cart.tenantId]);
        if (requireStatuses && requireStatuses.length > 0) {
          const guardedRaw: unknown = await em.query(
            `UPDATE pos_carts
                SET status = $3, lines = $4::jsonb, customer_phone = $5, discount = $6::jsonb, updated_at = now()
              WHERE id = $1::uuid AND tenant_id = $2::uuid AND status = ANY($7::text[])
              RETURNING id`,
            [
              cart.id,
              cart.tenantId,
              cart.status,
              JSON.stringify(cart.lines),
              cart.customerPhone ?? null,
              cart.discount ? JSON.stringify(cart.discount) : null,
              requireStatuses
            ]
          );
          const guardedRows = Array.isArray((guardedRaw as unknown[])?.[0])
            ? ((guardedRaw as unknown[])[0] as unknown[])
            : (guardedRaw as unknown[]);
          if (!Array.isArray(guardedRows) || guardedRows.length === 0) {
            throw new HttpException('CART_COMPLETED', 409);
          }
          return;
        }
        await em.query(
          `INSERT INTO pos_carts (id, tenant_id, device_id, status, lines, customer_phone, discount, created_by, created_at, updated_at)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9::timestamptz, now())
           ON CONFLICT (id) DO UPDATE
             SET status = EXCLUDED.status,
                 lines = EXCLUDED.lines,
                 customer_phone = EXCLUDED.customer_phone,
                 discount = EXCLUDED.discount,
                 updated_at = now()`,
          [
            cart.id,
            cart.tenantId,
            cart.deviceId,
            cart.status,
            JSON.stringify(cart.lines),
            cart.customerPhone ?? null,
            cart.discount ? JSON.stringify(cart.discount) : null,
            cart.createdBy,
            cart.createdAt
          ]
        );
      });
    } catch (err) {
      // SYS2-DB-003: a guard rejection (the cart is no longer open/held) is a
      // client-visible 409, NOT a storage failure — rethrow before the 503
      // mapping and leave the cart object intact.
      if (err instanceof HttpException) throw err;
      // APIDB-020: DB persistence is the production default, so a failed save is
      // an infrastructure error, not a silent success. Remove the memory ghost
      // (in DB mode the Map is never read back) and surface 503 problem+json so
      // clients and monitoring see the cart was not persisted.
      this.carts.delete(cart.id);
      this.logger.error(
        `Failed to persist cart ${cart.id} (tenant ${cart.tenantId}): ${err instanceof Error ? err.message : String(err)}`
      );
      throw new HttpException(
        { code: 'CART_STORAGE_UNAVAILABLE', message: 'Cart storage is temporarily unavailable' },
        503
      );
    }
  }

  /**
   * SYS-DB-001: take the cart row's write lock and atomically claim the
   * open->completed transition before any sale writes. The previous flow did a
   * plain SELECT (loadCart) + an in-memory `status !== 'open'` check, so two
   * concurrent checkouts of one cart (double-tap, key-less retry) both passed
   * and both committed a full sale. The guarded UPDATE serializes them: the
   * loser blocks until the winner commits, then matches zero rows and gets
   * CART_COMPLETED/409. Runs inside the checkout UnitOfWork, so a later
   * failure rolls the status back to 'open'.
   */
  private async claimCartForCheckout(tenantId: string, cartId: string): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    const raw: unknown = await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      return em.query(
        `UPDATE pos_carts
            SET status = 'completing', updated_at = now()
          WHERE id = $1::uuid AND tenant_id = $2::uuid AND status = 'open'
          RETURNING id`,
        [cartId, tenantId]
      );
    });
    const rows = Array.isArray((raw as unknown[])?.[0]) ? ((raw as unknown[])[0] as unknown[]) : (raw as unknown[]);
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new HttpException('CART_COMPLETED', 409);
    }
  }

  private async loadCart(tenantId: string, cartId: string): Promise<Cart> {
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    // F-049: When DB is initialized, pos_carts is the SOLE source of truth so
    // multi-replica deployments and transaction rollbacks never read stale
    // in-memory state. The Map is only consulted in no-DB/dev mode below.
    if (this.dataSource?.isInitialized) {
      // APIDB-020: a non-uuid cartId can never match the uuid column - reject it
      // as a client error (the same 404 the pre-fix memory fallback produced)
      // instead of letting the query throw a raw UUID syntax error.
      if (!UUID_RE.test(cartId)) {
        throw new HttpException('CART_NOT_FOUND', 404);
      }
      let rows: {
        id: string;
        tenant_id: string;
        device_id: string;
        status: Cart['status'];
        lines: CartLine[];
        customer_phone: string | null;
        discount: Cart['discount'] | null;
        created_by: string;
        created_at: Date;
      }[];
      try {
        rows = await withTx(this.dataSource, async (em) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
          return em.query(
            `SELECT id::text AS id, tenant_id::text AS tenant_id, device_id, status, lines, customer_phone, discount, created_by, created_at
             FROM pos_carts
             WHERE id = $1::uuid AND tenant_id = $2::uuid`,
            [cartId, tenantId]
          );
        });
      } catch (err) {
        // APIDB-020: fail closed — a DB read error must never fall back to
        // memory on a replica that lacks the row (that produced false 404s).
        this.logger.error(
          `Failed to load cart ${cartId} (tenant ${tenantId}): ${err instanceof Error ? err.message : String(err)}`
        );
        throw new HttpException(
          { code: 'CART_STORAGE_UNAVAILABLE', message: 'Cart storage is temporarily unavailable' },
          503
        );
      }
      if (rows.length > 0) {
        const r = rows[0];
        const loaded: Cart = {
          id: r.id,
          tenantId: r.tenant_id,
          deviceId: r.device_id,
          status: r.status,
          lines: Array.isArray(r.lines) ? r.lines : [],
          customerPhone: r.customer_phone ?? undefined,
          discount: r.discount ?? undefined,
          createdBy: r.created_by,
          createdAt: new Date(r.created_at).toISOString()
        };
        this.carts.set(loaded.id, loaded);
        return this.withComputedTotals(loaded, taxClasses);
      }
      throw new HttpException('CART_NOT_FOUND', 404);
    }
    const cached = this.carts.get(cartId);
    if (cached && cached.tenantId === tenantId) {
      return this.withComputedTotals(cached, taxClasses);
    }
    throw new HttpException('CART_NOT_FOUND', 404);
  }

  async openCart(tenantId: string, deviceId: string, userId: string): Promise<Cart> {
    const cart: Cart = this.withComputedTotals({
      id: randomUUID(),
      tenantId,
      deviceId,
      status: 'open',
      lines: [],
      createdBy: userId,
      createdAt: new Date().toISOString()
    });
    this.carts.set(cart.id, cart);
    await this.saveCartToDb(cart);
    return cart;
  }

  // FR-POS-001: add by barcode, SKU, or variant id.
  async addItem(tenantId: string, cartId: string, by: { barcode?: string; sku?: string; variantId?: string }, qty: number): Promise<Cart> {
    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    let lookup;
    if (by.variantId) lookup = await this.catalog.findVariant(tenantId, by.variantId);
    else if (by.barcode) lookup = await this.catalog.findVariantByCode(tenantId, by.barcode);
    else if (by.sku) lookup = await this.catalog.findVariantBySku(tenantId, by.sku);
    if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);
    // F-22 / cs-13 (3.12): draft and archived products cannot be sold via POS
    // (parity with storefront checkout, storefront.service.ts F-22).
    if (lookup.product.status !== 'active') {
      throw new HttpException(
        { code: 'PRODUCT_UNAVAILABLE', message: lookup.product.name + ' is not available for purchase' },
        409
      );
    }

    const existing = cart.lines.find((l) => l.variantId === lookup.variant.id);
    const currentQty = existing?.qty ?? 0;
    if (lookup.variant.stock < currentQty + qty) {
      throw new HttpException(
        { code: 'STOCK_INSUFFICIENT', message: lookup.variant.sku + ' has ' + lookup.variant.stock + ' in stock; ' + (currentQty + qty) + ' requested.' },
        409
      );
    }
    if (existing) {
      existing.qty += qty;
    } else {
      cart.lines.push({
        variantId: lookup.variant.id,
        name: lookup.product.name,
        sku: lookup.variant.sku,
        taxClass: lookup.product.taxClass,
        qty,
        unitPricePaisa: lookup.variant.pricePaisa,
        discountPaisa: 0
      });
    }
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    this.withComputedTotals(cart, taxClasses);
    // SYS2-DB-003: never resurrect a cart a concurrent checkout has claimed/completed.
    await this.saveCartToDb(cart, { requireStatuses: ['open'] });
    return cart;
  }

  // FR-POS-002 / BR-10: order-level discount; discounts above the configured
  // threshold require a PIN-verified elevation token.
  async applyDiscount(
    tenantId: string,
    cartId: string,
    type: 'percent' | 'amount',
    value: number,
    reason?: string,
    elevationToken?: string
  ): Promise<Cart> {
    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    if (type === 'percent' && value > 100) throw new HttpException('DISCOUNT_TOO_LARGE', 400);
    const threshold = parseDiscountThresholdPercent(process.env.PIN_DISCOUNT_THRESHOLD_PERCENT);
    // qa-08 (6.10): the threshold decision is the pure selectApplicableDiscount
    // in pos/pricing.ts (directly unit- and mutation-tested there).
    const subtotal = cart.lines.reduce((sum, line) => sum + line.unitPricePaisa * line.qty, 0);
    const exceeds = selectApplicableDiscount({ type, value }, threshold, subtotal);
    if (exceeds && !(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', tenantId, true))) {
      throw new HttpException(
        {
          code: 'PIN_REQUIRED',
          message: 'Staff PIN required for discounts above the ' + threshold + '% threshold',
          field: 'discount',
          threshold_percent: threshold
        },
        403
      );
    }
    cart.discount = { type, value, reason };
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    this.withComputedTotals(cart, taxClasses);
    await this.saveCartToDb(cart, { requireStatuses: ['open'] });
    return cart;
  }

  async attachCustomer(tenantId: string, cartId: string, phone: string): Promise<Cart> {
    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    const normalized = normalizePhone(phone);
    cart.customerPhone = normalized;
    await this.customers.upsertByPhone(tenantId, { phone: normalized });
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    this.withComputedTotals(cart, taxClasses);
    await this.saveCartToDb(cart, { requireStatuses: ['open'] });
    return cart;
  }

  async hold(tenantId: string, cartId: string): Promise<Cart> {
    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status === 'open') cart.status = 'held';
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    this.withComputedTotals(cart, taxClasses);
    // Idempotent for an already-held cart, but never for a completed one.
    await this.saveCartToDb(cart, { requireStatuses: ['open', 'held'] });
    return cart;
  }

  async resume(tenantId: string, cartId: string): Promise<Cart> {
    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status === 'held') cart.status = 'open';
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    this.withComputedTotals(cart, taxClasses);
    // Idempotent for an already-open cart, but never for a completed one.
    await this.saveCartToDb(cart, { requireStatuses: ['held', 'open'] });
    return cart;
  }

  // F-020 / cs-02: Discount proration via @clothmarket/shared; tax is assessed on the
  // DISCOUNTED net line amounts (net-of-discount parity with shared/tax.ts and the
  // storefront): total = subtotal - discount + tax. The shared helper already computes
  // net-based tax; the recompute below mirrors its half-up formula so the recorded
  // line.taxPaisa / taxBreakdown figures match shared exactly.
  private totals(cart: Cart, taxClasses?: TaxClassConfig[]) {
    const calculated = calculateOrderTotals(
      cart.lines.map((l) => ({
        variantId: l.variantId,
        qty: l.qty,
        unitPricePaisa: l.unitPricePaisa,
        taxClass: l.taxClass
      })),
      taxClasses,
      cart.discount ? { type: cart.discount.type, value: cart.discount.value } : null
    );

    let taxPaisa = 0;
    const breakdownMap = new Map<string, { taxClass: string; rateBps: number; amountPaisa: number }>();
    const lines = calculated.lines.map((line) => {
      // cs-02: Half-up rounding, BigInt-safe on the DISCOUNTED net amount —
      // identical formula to @clothmarket/shared tax.ts (line.netPaisa is the
      // gross minus the Hamilton-prorated discount, tax.ts:139).
      const lineTax = Number((BigInt(line.netPaisa) * BigInt(line.rateBps) + 5000n) / 10000n);
      taxPaisa += lineTax;
      const entry = breakdownMap.get(line.taxClass);
      if (entry) {
        entry.amountPaisa += lineTax;
      } else {
        breakdownMap.set(line.taxClass, {
          taxClass: line.taxClass,
          rateBps: line.rateBps,
          amountPaisa: lineTax
        });
      }
      return { ...line, taxPaisa: lineTax, totalPaisa: line.netPaisa + lineTax };
    });

    return {
      subtotalPaisa: calculated.subtotalPaisa,
      discountPaisa: calculated.discountPaisa,
      taxPaisa,
      totalPaisa: calculated.subtotalPaisa - calculated.discountPaisa + taxPaisa,
      lines,
      taxBreakdown: Array.from(breakdownMap.values())
    };
  }

  // mob-10: server-side totals preview for the dead-letter Modify Items flow.
  // Computes the EXACT total checkout() will require (current variant prices,
  // tenant tax classes, order discount) via the same private totals() helper.
  // Deliberately skips stock and PIN-elevation checks: the preview must price
  // sales that are blocked on STOCK_INSUFFICIENT, and enforcement stays at
  // checkout. No cart is created and nothing is persisted.
  async quote(
    tenantId: string,
    items: { variantId: string; qty: number }[],
    discount?: { type: 'percent' | 'amount'; value: number }
  ): Promise<{
    subtotalPaisa: number;
    discountPaisa: number;
    taxPaisa: number;
    totalPaisa: number;
    // loy-02: loyalty economics so clients (mobile dead-letter flow) can
    // preview earn/redeem without a second request.
    loyalty: { enabled: boolean; earnDivisorPaisa: number; paisaPerPoint: number };
  }> {
    if (items.length === 0) throw new HttpException('CART_EMPTY', 400);
    if (discount && discount.type === 'percent' && discount.value > 100) {
      throw new HttpException('DISCOUNT_TOO_LARGE', 400);
    }
    const lines: CartLine[] = [];
    // SYS-PERF-001: resolve the whole cart in ONE query (was one sequential
    // findVariant per line, ~10 round trips for a 10-line sale).
    const lookups = await this.catalog.findVariantsForCheckout(
      tenantId,
      items.map((i) => i.variantId)
    );
    for (const item of items) {
      const lookup = lookups.get(String(item.variantId).toLowerCase());
      if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);
      // F-22 / cs-13 (3.12): draft and archived products cannot be quoted
      // (same decision as addItem and storefront checkout).
      if (lookup.product.status !== 'active') {
        throw new HttpException(
          { code: 'PRODUCT_UNAVAILABLE', message: lookup.product.name + ' is not available for purchase' },
          409
        );
      }
      const existing = lines.find((l) => l.variantId === lookup.variant.id);
      if (existing) {
        existing.qty += item.qty;
      } else {
        lines.push({
          variantId: lookup.variant.id,
          name: lookup.product.name,
          sku: lookup.variant.sku,
          taxClass: lookup.product.taxClass,
          qty: item.qty,
          unitPricePaisa: lookup.variant.pricePaisa,
          discountPaisa: 0
        });
      }
    }
    const taxClasses = await this.getTenantTaxClasses(tenantId);
    const t = this.totals(
      {
        id: randomUUID(),
        tenantId,
        deviceId: 'quote',
        status: 'open',
        lines,
        discount,
        createdBy: 'quote',
        createdAt: new Date().toISOString()
      },
      taxClasses
    );
    const loyaltyCfg = await this.loyalty.getConfig(tenantId);
    return {
      subtotalPaisa: t.subtotalPaisa,
      discountPaisa: t.discountPaisa,
      taxPaisa: t.taxPaisa,
      totalPaisa: t.totalPaisa,
      loyalty: {
        enabled: loyaltyCfg.enabled,
        earnDivisorPaisa: loyaltyCfg.earnDivisorPaisa,
        paisaPerPoint: loyaltyCfg.paisaPerPoint
      }
    };
  }

  // FR-POS-005 / BR-04 / BR-05 / BR-09: atomic sale completion.
  async checkout(
    tenantId: string,
    cartId: string,
    payments: PaymentLine[],
    customerPhone: string | undefined,
    idempotencyKey: string | undefined,
    userId: string,
    redeemPoints = 0,
    /** SYS-API-011: documented customer.name, persisted on the snapshot. */
    customerName?: string,
    /**
     * SYS-API-003: the direct endpoint computes its own richer request hash
     * (items/discount/customer/payments/redeem) and passes it here so the
     * pre-check, the claim and completeCheckout all use the SAME hash. Without
     * it, a same-payload retry of POST /pos/checkout compared the direct hash
     * against the stored cart-path hash and always 409'd.
     */
    requestHashOverride?: string
  ): Promise<unknown> {
    // mob-03 / 0.19: exclude cartId from the hash. Clients rebuild the cart on
    // every retry (a new cartId per attempt), so a cart-scoped hash can never
    // match a replay of the same logical sale and forces 409
    // IDEMPOTENCY_KEY_REUSED. The key itself is unique per sale (client uuid /
    // queue item id), so hashing the payment/customer payload is a sufficient
    // reuse guard - mirroring storefront.service.ts which hashes payload
    // fields only (no volatile server-issued id).
    const requestHash =
      requestHashOverride ??
      createHash('sha256')
        .update(
          JSON.stringify({
            payments: payments.map((p) => ({ method: p.method, amountPaisa: p.amountPaisa })),
            customerPhone: customerPhone ? normalizePhone(customerPhone) : null,
            redeemPoints
          })
        )
        .digest('hex');

    if (idempotencyKey) {
      try {
        const existing = await this.orders.getCheckoutReplay(tenantId, idempotencyKey, requestHash);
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
    // SYS-DB-007: block new sales on an ended subscription. Placed after the
    // idempotency replay so a retry of an already-committed sale still
    // returns its receipt.
    await assertSubscriptionActive(this.dataSource, tenantId);

    const cart = await this.loadCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    if (cart.lines.length === 0) throw new HttpException('CART_EMPTY', 400);

    const taxClasses = await this.getTenantTaxClasses(tenantId);
    const { subtotalPaisa, discountPaisa, taxPaisa, totalPaisa: baseTotalPaisa, lines: calculatedLines, taxBreakdown } =
      this.totals(cart, taxClasses);
    const tenderedPaisa = payments.reduce((sum, p) => sum + p.amountPaisa, 0);

    let response: unknown = null;
    // AUD-C1-012: track claim OWNERSHIP — the catch must only release a claim
    // this request actually acquired. A concurrent duplicate with the same key
    // but a different payload throws IDEMPOTENCY_KEY_REUSED without owning the
    // claim; releasing then deleted the OTHER (completed) checkout's
    // idempotency row and a replay of its payload would create a duplicate order.
    let ownedClaim = false;
    try {
      response = await this.uow.run(async () => {
        if (idempotencyKey) {
          ownedClaim = await this.ordersService.tryClaimCheckout(tenantId, idempotencyKey, requestHash);
          if (!ownedClaim) {
            const replay = await this.orders.getCheckoutReplay(tenantId, idempotencyKey, requestHash);
            if (replay) return replay;
            throw new HttpException(
              { code: 'CHECKOUT_IN_PROGRESS', message: 'A checkout with this idempotency key is already in progress' },
              409
            );
          }
        }

        const rawPhone = customerPhone ?? cart.customerPhone;
        const phone = rawPhone ? normalizePhone(rawPhone) : undefined;

        let orderDiscountPaisa = discountPaisa;
        let totalPaisa = baseTotalPaisa;
        // loy-02: per-tenant loyalty economics from tenants.loyalty_config.
        const loyaltyCfg = await this.loyalty.getConfig(tenantId);
        // loy-01: the redeemed paisa is persisted on the order so reversal
        // paths can credit the points back idempotently.
        let loyaltyRedeemedPaisa = 0;
        // SYS-API-002: persist the exact point count, not just the paisa value.
        let loyaltyRedeemedPoints = 0;
        if (redeemPoints > 0) {
          if (!loyaltyCfg.enabled) {
            throw new HttpException({ code: 'LOYALTY_DISABLED', message: 'Loyalty program is disabled for this shop' }, 400);
          }
          if (!phone) {
            throw new HttpException({ code: 'POINTS_NEED_CUSTOMER', message: 'Attach a customer to redeem points' }, 400);
          }
          const currentPoints = await this.loyalty.balance(tenantId, phone);
          if (currentPoints < redeemPoints) {
            throw new Error('INSUFFICIENT_POINTS');
          }
          // F-005: Cap redeemed points to the order total so excess points are never burned.
          const maxNeededPoints = Math.ceil(baseTotalPaisa / loyaltyCfg.paisaPerPoint);
          const effectivePoints = Math.min(redeemPoints, maxNeededPoints);
          if (effectivePoints > 0) {
            await this.loyalty.redeem(tenantId, phone, effectivePoints, 'redeem_order', cartId);
          }
          const redeemedPaisa = Math.min(baseTotalPaisa, effectivePoints * loyaltyCfg.paisaPerPoint);
          loyaltyRedeemedPaisa = redeemedPaisa;
          loyaltyRedeemedPoints = effectivePoints;
          orderDiscountPaisa = discountPaisa + redeemedPaisa;
          totalPaisa = Math.max(0, baseTotalPaisa - redeemedPaisa);
        }
        if (tenderedPaisa < totalPaisa) {
          throw new HttpException(
            { code: 'INVALID_PAYMENT', message: 'Paid ' + tenderedPaisa + ' is less than total ' + totalPaisa },
            400
          );
        }

        const changeDuePaisa = tenderedPaisa - totalPaisa;
        // F-29 / F-005: Record net applied payment on the order/payment rows and omit 0-paisa rows
        // so 100%-discounted or loyalty-covered checkouts still satisfy the DB
        // per-row CHECK payments_amount_paisa_check (amount_paisa > 0,
        // 001_initial_schema.sql) and the net recorded payments sum exactly to
        // the order total. SYS-DB-005: the named constraint exists but only
        // enforces the per-row amount > 0; the "sum equals order total" part is
        // application-enforced (the tendered >= total check here plus
        // allocateChange in pos/pricing.ts) — no DB trigger enforces the sum.
        // qa-08 (6.10): the allocation itself is the pure allocateChange in pos/pricing.ts.
        const netPayments: PaymentLine[] = allocateChange(payments, changeDuePaisa);

        // DB-009 (6.31): generate the order id BEFORE the stock write so the
        // ledger rows can reference the order they belong to.
        const orderId = randomUUID();
        // SYS-DB-001: claim the cart's lifecycle transition under a row lock
        // before touching stock/orders/loyalty, so a concurrent duplicate
        // checkout cannot commit a second sale for the same cart.
        await this.claimCartForCheckout(tenantId, cartId);

        // ARCH-011 (6.4): reservation through the catalog domain facade —
        // one batch validation SELECT + the guarded batch stock UPDATE
        // (PERF-004), with the F-22 active-product re-check. Stock locks
        // always precede the sequence lock (DB-020), so the order documents
        // are created after this call.
        await this.catalogService.reserveForCheckout(
          tenantId,
          cart.lines.map((l) => ({ variantId: l.variantId, qty: l.qty, sku: l.sku })),
          orderId,
          userId,
          'pos checkout'
        );

        // SYS3-API-001: upsert the customer BEFORE fulfillCheckout so a
        // first-time POS buyer's customer row exists when addOrder resolves
        // orders.customer_id (mirrors storefront checkout, which upserts
        // first). Previously POS wrote the order before the upsert, so a
        // brand-new phone left customer_id NULL forever.
        if (phone) {
          await this.customers.upsertByPhone(tenantId, { phone, ...(customerName ? { name: customerName } : {}) });
        }

        const now = new Date().toISOString();
        // ARCH-011 (6.4): document writes through the orders domain facade —
        // order (sequence allocated at insert), loyalty linkage, sale invoice
        // and net payment attachment, all inside this UnitOfWork transaction.
        const { order, invoice } = await this.ordersService.fulfillCheckout(tenantId, {
          id: orderId,
          source: 'pos',
          status: 'confirmed',
          customerSnapshot: { phone, ...(customerName ? { name: customerName } : {}) },
          subtotalPaisa,
          discountPaisa: orderDiscountPaisa,
          taxPaisa,
          shippingPaisa: 0,
          totalPaisa,
          paidPaisa: totalPaisa,
          codFlag: false,
          payments: netPayments,
          items: cart.lines.map((l, idx) => ({
            variantId: l.variantId,
            name: l.name,
            sku: l.sku,
            qty: l.qty,
            unitPricePaisa: l.unitPricePaisa,
            discountPaisa: calculatedLines[idx]?.discountPaisa ?? l.discountPaisa ?? 0,
            taxPaisa: calculatedLines[idx]?.taxPaisa ?? 0,
            status: 'deducted' as const,
            returnedQty: 0
          })),
          timeline: [{ status: 'confirmed', at: now, by: userId }],
          createdBy: userId,
          createdAt: now,
          loyaltyRedeemedPaisa,
          loyaltyRedeemedPoints,
          taxBreakdown
        });

        if (phone) {
          await this.customers.touchOnOrder(tenantId, phone, totalPaisa);
          const earned = loyaltyCfg.enabled ? Math.floor(totalPaisa / loyaltyCfg.earnDivisorPaisa) : 0;
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', cartId);
            // SYS2-backend-api-006: persist the exact award so a later
            // cancel/void/return claws back this count, not a reconstruction
            // at a possibly-changed divisor.
            await this.orders.setLoyaltyEarnedPoints(tenantId, order.id, earned);
          }
        }

        // F-32 / F-35: Enqueue webhooks and notifications inside the transaction
        // so they commit atomically and never re-fire on idempotency replays.
        await this.webhooks.dispatch(tenantId, 'order.created', {
          order: order.number,
          total_paisa: order.totalPaisa
        });
        await this.notifications.send({
          tenantId,
          channel: 'sms',
          template: 'sale_completed',
          recipient: phone ?? 'shop',
          payload: { order: order.number, total: order.totalPaisa }
        });

        // F-049: Mark cart completed inside the UnitOfWork transaction so cart status
        // and order creation commit or roll back together.
        cart.status = 'completed';
        await this.saveCartToDb(cart);

        const result = {
          order,
          invoice,
          receipt_url: null,
          change_due_paisa: changeDuePaisa,
          // SYS-MOB-001: the committed total on the receipt's top level so an
          // offline replay can compare it against the cash collected at
          // enqueue time (the nested order.totalPaisa remains the canonical
          // copy). No pricing or payment behaviour changes.
          total_paisa: order.totalPaisa,
          order_number: order.number
        };
        if (idempotencyKey) {
          await this.ordersService.completeCheckout(tenantId, idempotencyKey, order.number, result, requestHash);
        }
        return result;
      });
    } catch (err) {
      cart.status = 'open';
      // AUD-C1-012: release only a claim this request owned; a foreign claim
      // (IDEMPOTENCY_KEY_REUSED) must survive so its order stays replay-safe.
      if (idempotencyKey && ownedClaim) {
        await this.ordersService.releaseCheckout(tenantId, idempotencyKey);
      }
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'IDEMPOTENCY_KEY_REUSED') {
        throw new HttpException(
          { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different checkout payload' },
          409
        );
      }
      if (message === 'STOCK_INSUFFICIENT') {
        throw new HttpException({ code: 'STOCK_INSUFFICIENT', message: 'Not enough stock' }, 409);
      }
      if (message === 'INSUFFICIENT_POINTS') {
        throw new HttpException({ code: 'INSUFFICIENT_POINTS', message: 'Not enough loyalty points' }, 409);
      }
      throw err;
    }

    return response;
  }

  // F-007 / F-033 / F-038: Single-call atomic POS checkout. Checks idempotency replay BEFORE
  // any stock lookup, cart mutation, or PIN elevation token consumption.
  async checkoutDirect(
    tenantId: string,
    dto: SingleCheckoutDto,
    idempotencyKey: string | undefined,
    elevationToken: string | undefined,
    userId: string
  ): Promise<unknown> {
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          items: dto.items.map((i) => ({
            variantId: i.variantId ?? null,
            sku: i.sku ?? null,
            barcode: i.barcode ?? null,
            qty: i.qty
          })),
          discount: dto.discount ? { type: dto.discount.type, value: dto.discount.value } : null,
          customerPhone: dto.customer?.phone ? normalizePhone(dto.customer.phone) : null,
          redeemPoints: dto.redeem_points ?? 0,
          payments: dto.payments.map((p) => ({ method: p.method, amountPaisa: p.amountPaisa }))
        })
      )
      .digest('hex');

    if (idempotencyKey) {
      try {
        const existing = await this.orders.getCheckoutReplay(tenantId, idempotencyKey, requestHash);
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

    if (dto.discount && dto.discount.type === 'percent' && dto.discount.value > 100) {
      throw new HttpException('DISCOUNT_TOO_LARGE', 400);
    }

    // SYS-PERF-001: resolve every line with at most two batched queries (ids
    // and codes) instead of one sequential lookup per line. Behavior is
    // identical to the per-line path (barcode/SKU semantics preserved).
    const variantIds = dto.items.filter((i) => i.variantId).map((i) => i.variantId as string);
    const codes = dto.items
      .flatMap((i) => [i.barcode, i.sku])
      .filter((c): c is string => typeof c === 'string' && c.length > 0);
    const [byId, byCode] = await Promise.all([
      variantIds.length > 0
        ? this.catalog.findVariantsForCheckout(tenantId, variantIds)
        : Promise.resolve(new Map<string, never>()),
      codes.length > 0
        ? this.catalog.findVariantsByCodes(tenantId, codes)
        : Promise.resolve(new Map<string, never>())
    ]);

    // Resolve and aggregate lines before opening the transaction
    const lineMap = new Map<string, CartLine>();
    for (const item of dto.items) {
      let lookup: import('../catalog/catalog.repository').CheckoutVariantLookup | undefined;
      if (item.variantId) lookup = byId.get(String(item.variantId).toLowerCase());
      else if (item.barcode) lookup = byCode.get(item.barcode);
      else if (item.sku) lookup = byCode.get(item.sku);
      if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);
      // F-22 / cs-13 (3.12): draft and archived products cannot be sold via
      // direct checkout (same decision as addItem and storefront checkout).
      if (lookup.product.status !== 'active') {
        throw new HttpException(
          { code: 'PRODUCT_UNAVAILABLE', message: lookup.product.name + ' is not available for purchase' },
          409
        );
      }
      const existing = lineMap.get(lookup.variant.id);
      const nextQty = (existing?.qty ?? 0) + item.qty;
      if (lookup.variant.stock < nextQty) {
        throw new HttpException(
          {
            code: 'STOCK_INSUFFICIENT',
            message: lookup.variant.sku + ' has ' + lookup.variant.stock + ' in stock; ' + nextQty + ' requested.'
          },
          409
        );
      }
      if (existing) {
        existing.qty = nextQty;
      } else {
        lineMap.set(lookup.variant.id, {
          variantId: lookup.variant.id,
          name: lookup.product.name,
          sku: lookup.variant.sku,
          taxClass: lookup.product.taxClass,
          qty: item.qty,
          unitPricePaisa: lookup.variant.pricePaisa,
          discountPaisa: 0
        });
      }
    }

    const lines = [...lineMap.values()];
    if (lines.length === 0) throw new HttpException('CART_EMPTY', 400);

    // Check discount PIN threshold (peek first, consume inside uow.run after preconditions)
    const threshold = parseDiscountThresholdPercent(process.env.PIN_DISCOUNT_THRESHOLD_PERCENT);
    let requiresElevation = false;
    if (dto.discount && dto.discount.value > 0) {
      if (dto.discount.type === 'percent') {
        requiresElevation = dto.discount.value > threshold;
      } else {
        const sub = lines.reduce((s, l) => s + l.unitPricePaisa * l.qty, 0);
        requiresElevation = sub > 0 && dto.discount.value > Math.round((sub * threshold) / 100);
      }
    }
    if (requiresElevation && !(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', tenantId, false))) {
      throw new HttpException(
        {
          code: 'PIN_REQUIRED',
          message: 'Staff PIN required for discounts above the ' + threshold + '% threshold',
          field: 'discount',
          threshold_percent: threshold
        },
        403
      );
    }

    const taxClasses = await this.getTenantTaxClasses(tenantId);
    const virtualCart: Cart = {
      id: randomUUID(),
      tenantId,
      deviceId: dto.device_id || 'pos-direct',
      status: 'open',
      lines,
      customerPhone: dto.customer?.phone ? normalizePhone(dto.customer.phone) : undefined,
      discount: dto.discount ? { type: dto.discount.type, value: dto.discount.value, reason: dto.discount.reason } : undefined,
      createdBy: userId,
      createdAt: new Date().toISOString()
    };
    this.withComputedTotals(virtualCart, taxClasses);

    if (requiresElevation && !(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', tenantId, true))) {
      throw new HttpException(
        {
          code: 'PIN_REQUIRED',
          message: 'Staff PIN required or elevation token already used',
          field: 'discount',
          threshold_percent: threshold
        },
        403
      );
    }

    this.carts.set(virtualCart.id, virtualCart);
    await this.saveCartToDb(virtualCart);
    return this.checkout(
      tenantId,
      virtualCart.id,
      dto.payments.map((p) => ({ method: p.method, amountPaisa: p.amountPaisa })),
      dto.customer?.phone,
      idempotencyKey,
      userId,
      dto.redeem_points ?? 0,
      dto.customer?.name,
      requestHash
    );
  }

  async getCheckoutIdempotencyStatus(
    tenantId: string,
    key: string
  ): Promise<{ status: 'completed' | 'in_progress' | 'not_found'; receipt: unknown }> {
    if (this.orders.getCheckoutStatus) {
      const res = await this.orders.getCheckoutStatus(tenantId, key);
      return { status: res.status, receipt: res.response ?? null };
    }
    const replay = await this.orders.getCheckoutReplay(tenantId, key);
    return replay ? { status: 'completed', receipt: replay } : { status: 'not_found', receipt: null };
  }

  // FR-POS-006 / FR-INV-003 / BR-12 / F-09: return with credit note, discount proration,
  // and stock restore. Refunds require a PIN-verified single-use elevation token.
  async returnItems(
    tenantId: string,
    invoiceId: string,
    items: { variantId: string; qty: number; reason?: string }[],
    refundMethod: 'cash' | 'original',
    userId: string,
    elevationToken?: string,
    idempotencyKey?: string
  ): Promise<{ credit_note: unknown; restored: boolean }> {
    if (!elevationToken) {
      throw new HttpException(
        { code: 'PIN_REQUIRED', message: 'Staff PIN required for returns and refunds', field: 'returns' },
        403
      );
    }
    // F-021: Aggregate duplicate variantId entries before checking remaining
    // quantities so split entries in the same request cannot exceed the sold
    // quantity.
    const aggregatedItems = this.aggregateReturnItems(items);
    // APIDB-003: idempotent returns reuse checkout_idempotency under a distinct
    // namespace so a return key can never collide with a checkout key.
    const requestHash = posReturnRequestHash({ invoiceId, items: aggregatedItems, refundMethod });
    const nsKey = idempotencyKey ? 'return:' + idempotencyKey : undefined;
    if (nsKey) {
      // Replay BEFORE the single-use elevation token is consumed: a retry of
      // an already-completed return gets the stored credit note instead of
      // 403 PIN_REQUIRED or a duplicate restore.
      try {
        const existing = await this.orders.getCheckoutReplay(tenantId, nsKey, requestHash);
        if (existing) return existing as { credit_note: unknown; restored: boolean };
      } catch (err) {
        if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
          throw new HttpException(
            { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different return payload' },
            409
          );
        }
        throw err;
      }
    }

    try {
      return await this.uow.run(async () => {
        if (nsKey) {
          // Claim first inside the transaction: a failed return rolls the
          // claim back, so the key stays retry-able, and a concurrent
          // duplicate blocks on the PK insert and then replays the stored
          // result once the first commits.
          const owned = await this.ordersService.tryClaimCheckout(tenantId, nsKey, requestHash);
          if (!owned) {
            const replay = await this.orders.getCheckoutReplay(tenantId, nsKey, requestHash);
            if (replay) return replay as { credit_note: unknown; restored: boolean };
            throw new HttpException(
              { code: 'RETURN_IN_PROGRESS', message: 'A return with this idempotency key is already in progress' },
              409
            );
          }
        }
        const invoice = await this.orders.findInvoice(tenantId, invoiceId);
        if (!invoice || !invoice.orderId) throw new HttpException('INVOICE_NOT_FOUND', 404);
        if (invoice.voided) throw new HttpException({ code: 'INVOICE_VOIDED', message: 'Cannot return against a voided invoice' }, 409);
        const order = await this.orders.findOrderForUpdate(tenantId, invoice.orderId);
        if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);

      const allLineDiscountsZero = order.items.every((l) => (l.discountPaisa ?? 0) === 0);
      let totalLineRefundPaisa = 0;
      for (const item of aggregatedItems) {
        const line = order.items.find((l) => l.variantId === item.variantId);
        if (!line) throw new HttpException('LINE_NOT_FOUND', 404);
        const remaining = line.qty - (line.returnedQty ?? 0);
        if (item.qty > remaining) throw new HttpException('RETURN_QTY_EXCEEDED', 409);
        if (line.status === 'restored') {
          throw new HttpException(
            { code: 'ALREADY_RESTORED', message: 'Order line stock has already been restored' },
            409
          );
        }
        const lineGrossPaisa = line.unitPricePaisa * line.qty;
        const lineDiscountPaisa =
          !allLineDiscountsZero || order.discountPaisa <= 0 || order.subtotalPaisa <= 0
            ? (line.discountPaisa ?? 0)
            : Math.round((lineGrossPaisa * order.discountPaisa) / order.subtotalPaisa);
        // ARCH-014: same per-line proration as ReturnsService.approve.
        totalLineRefundPaisa += prorateLineRefundPaisa({
          lineGrossPaisa,
          lineDiscountPaisa,
          lineTaxPaisa: line.taxPaisa ?? 0,
          lineQty: line.qty,
          returnQty: item.qty
        });
      }

      // Order-eligibility is checked AFTER quantity validation so an
      // over-quantity request against a returned/unpaid order reports the
      // quantity violation first (challenger-financial "Excessive Returns").
      if (
        order.status === 'cancelled' ||
        order.status === 'returned' ||
        order.status === 'pending' ||
        order.paidPaisa <= 0
      ) {
        throw new HttpException(
          { code: 'ORDER_NOT_ELIGIBLE', message: 'Cannot return items on an unpaid, cancelled, or already returned order' },
          409
        );
      }

      // Consume the single-use elevation token now that preconditions passed (F-18 / P4-H01).
      if (!(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', tenantId, true))) {
        throw new HttpException(
          { code: 'PIN_REQUIRED', message: 'Elevation token has already been used or expired', field: 'returns' },
          403
        );
      }

      const amountPaisa = Math.min(order.paidPaisa, totalLineRefundPaisa);

      // PERF-004: one batch restore + movement write for the whole return
      // (still inside uow.run, so the DB-008 QTY_EXCEEDS backstop rollback
      // below also reverts this batch).
      await this.catalog.adjustStocks(
        tenantId,
        aggregatedItems.map((item) => ({
          variantId: item.variantId,
          delta: item.qty,
          reason: 'return',
          note: item.reason ?? 'pos return',
          refType: 'order',
          refId: order.id
        })),
        userId
      );
      try {
        await this.orders.restoreOrderItems(tenantId, order.id, aggregatedItems);
      } catch (err) {
        // DB-008 backstop: the repository now fails closed instead of silently
        // clamping an over-return (race between validation and write). The uow
        // rollback also reverts the adjustStock calls made above.
        if (err instanceof Error && err.message === 'QTY_EXCEEDS') {
          throw new HttpException('RETURN_QTY_EXCEEDED', 409);
        }
        throw err;
      }
      // SYS3-FIN-001: snapshot the commission basis BEFORE reducing
      // paid_paisa; the write itself moves AFTER applyRefund so the reversal
      // always sees the pre-refund collected amount.
      const collectedBeforeRefund = order.paidPaisa;

      const refreshed = await this.orders.findOrder(tenantId, order.id);
      const isFullReturn = Boolean(
        refreshed && refreshed.items.length > 0 && refreshed.items.every((l) => (l.returnedQty ?? 0) >= l.qty)
      );
      if (isFullReturn) {
        try {
          await this.orders.transition(tenantId, order.id, 'returned', userId, { reason: 'pos_return' });
        } catch {
          // ignore if transition not allowed
        }
      }

      // P4-H03 / F-021 / ARCH-014: shared refund accounting — spend reversal
      // and clawback are proportional on partial and full returns; redeemed
      // points are credited back only on a FULL return (loy-01). loy-02:
      // corrections keep running even while the program is disabled.
      const note = await this.refundAccounting.applyRefund({
        tenantId,
        orderId: order.id,
        orderNumber: order.number,
        invoiceNumber: invoice.number,
        amountPaisa,
        refundMethod,
        clawbackReason: 'pos_return',
        collectedPaisa: collectedBeforeRefund,
        isFullReturn,
        customerPhone: order.customerSnapshot?.phone,
        loyaltyRedeemedPaisa: order.loyaltyRedeemedPaisa ?? 0,
        loyaltyRedeemedPoints: order.loyaltyRedeemedPoints ?? null,
        loyaltyEarnedPoints: order.loyaltyEarnedPoints ?? null
      });

      await this.orders.setPaidPaisa(tenantId, order.id, Math.max(0, order.paidPaisa - amountPaisa));
      const result = { credit_note: note, restored: true };
      if (nsKey) {
        await this.ordersService.completeCheckout(tenantId, nsKey, note.number, result, requestHash);
      }
      return result;
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
        throw new HttpException(
          { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different return payload' },
          409
        );
      }
      throw err;
    }
  }

  // F-021 / APIDB-003: merge duplicate variantId lines and sort them so the
  // idempotency request hash and the stock mutation see the same line set.
  private aggregateReturnItems(
    items: { variantId: string; qty: number; reason?: string }[]
  ): { variantId: string; qty: number; reason?: string }[] {
    const mergedMap = new Map<string, { variantId: string; qty: number; reason?: string }>();
    for (const item of items) {
      const prev = mergedMap.get(item.variantId);
      if (prev) {
        prev.qty += item.qty;
      } else {
        mergedMap.set(item.variantId, { ...item });
      }
    }
    return [...mergedMap.values()].sort((a, b) => (a.variantId < b.variantId ? -1 : 1));
  }

  // FR-POS-007 / P4-M01 / F-050: end-of-day POS Z-report with PKT day boundaries,
  // POS-only sales filtering, staff-scoped credit notes, and cash-only drawer deduction.
  // PERF-003: aggregates come from SQL (posAggregates); only per-method rows
  // cross the wire. The staff-scoped credit-note set and the
  // 'original'-only-when-order-is-a-scoped-sale gate are encoded in the repo
  // CTEs. Gross cash is captured BEFORE the netting loop so the cash drawer
  // deduction never double-subtracts refunds (mix is already netted).
  async zReport(tenantId: string, from?: string, to?: string, staffId?: string): Promise<unknown> {
    const pktToday = getPktDayRange();
    // SYS4-API-001: expand bare YYYY-MM-DD through the same PKT-aware helper
    // every other report surface uses (ReportsService.window / listOrders), so
    // a bare date anchors to the PKT day boundary instead of UTC midnight
    // (which shifted the window -5h relative to the other surfaces).
    let fromDate: Date;
    let toDate: Date;
    try {
      fromDate = from ? getPktDayRange(from, from).fromDate : pktToday.fromDate;
      toDate = to ? getPktDayRange(to, to).toDate : new Date();
    } catch {
      throw new HttpException({ code: 'INVALID_DATE_RANGE', message: 'Invalid from/to date parameters' }, 400);
    }
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime()) || fromDate > toDate) {
      throw new HttpException({ code: 'INVALID_DATE_RANGE', message: 'Invalid from/to date parameters' }, 400);
    }
    const agg = await this.orders.posAggregates(tenantId, fromDate, toDate, staffId);
    const mix: Record<string, number> = {};
    for (const m of agg.paymentMix) mix[m.method] = m.amountPaisa;
    const grossCash = mix['cash'] ?? 0;
    let cashRefundsPaisa = 0;
    for (const r of agg.refundsByMethod) {
      if (r.method === 'cash') cashRefundsPaisa += r.amountPaisa;
      if (mix[r.method] !== undefined) mix[r.method] = Math.max(0, mix[r.method] - r.amountPaisa);
    }
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      staff_id: staffId ?? null,
      sales_count: agg.orders,
      sales_paisa: agg.salesPaisa,
      refunds_count: agg.refundsCount,
      refunds_paisa: agg.refundsPaisa,
      cash_collected_paisa: Math.max(0, grossCash - cashRefundsPaisa),
      payment_mix: mix
    };
  }
}
