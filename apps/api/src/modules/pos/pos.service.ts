import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { UnitOfWork } from '../../database/unit-of-work';
import { PinService } from '../auth/pin.service';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { WebhooksService } from '../integrations/webhooks.service';
import { EARN_DIVISOR_PAISA, LoyaltyRepository, PAISA_PER_POINT } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository } from '../orders/orders.repository';

interface CartLine {
  variantId: string;
  name: string;
  sku: string;
  taxClass: string;
  qty: number;
  unitPricePaisa: number;
  discountPaisa: number;
}

interface Cart {
  id: string;
  tenantId: string;
  deviceId: string;
  status: 'open' | 'held' | 'completed' | 'expired';
  lines: CartLine[];
  customerPhone?: string;
  discount?: { type: 'percent' | 'amount'; value: number; reason?: string };
  createdBy: string;
  createdAt: string;
}

interface PaymentLine {
  method: 'cash' | 'card' | 'jazzcash' | 'easypaisa';
  amountPaisa: number;
  gatewayRef?: string;
}

// Dev tax classes; production reads per-shop tax_classes from tenants.settings
// (migration 001). Rates in basis points.
const TAX_RATES_BPS: Record<string, number> = { zero: 0, textile: 0, std: 1700 };

@Injectable()
export class PosService {
  private readonly carts = new Map<string, Cart>();

  constructor(
    private readonly catalog: CatalogRepository,
    private readonly orders: OrdersRepository,
    private readonly uow: UnitOfWork,
    private readonly notifications: NotificationService,
    private readonly customers: CustomerRepository,
    private readonly loyalty: LoyaltyRepository,
    private readonly webhooks: WebhooksService,
    private readonly pin: PinService
  ) {}

  openCart(tenantId: string, deviceId: string, userId: string): Cart {
    const cart: Cart = {
      id: randomUUID(),
      tenantId,
      deviceId,
      status: 'open',
      lines: [],
      createdBy: userId,
      createdAt: new Date().toISOString()
    };
    this.carts.set(cart.id, cart);
    return cart;
  }

  private getCart(tenantId: string, cartId: string): Cart {
    const cart = this.carts.get(cartId);
    if (!cart || cart.tenantId !== tenantId) throw new HttpException('CART_NOT_FOUND', 404);
    return cart;
  }

  // FR-POS-001: add by barcode, SKU, or variant id.
  async addItem(tenantId: string, cartId: string, by: { barcode?: string; sku?: string; variantId?: string }, qty: number): Promise<Cart> {
    const cart = this.getCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    let lookup;
    if (by.variantId) lookup = await this.catalog.findVariant(tenantId, by.variantId);
    else if (by.barcode) lookup = await this.catalog.findVariantByCode(tenantId, by.barcode);
    else if (by.sku) lookup = await this.catalog.findVariantBySku(tenantId, by.sku);
    if (!lookup) throw new HttpException('VARIANT_NOT_FOUND', 404);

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
    return cart;
  }

  // FR-POS-002 / BR-10: order-level discount; discounts above the configured
  // threshold require a PIN-verified elevation token.
  applyDiscount(
    tenantId: string,
    cartId: string,
    type: 'percent' | 'amount',
    value: number,
    reason?: string,
    elevationToken?: string
  ): Cart {
    const cart = this.getCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    if (type === 'percent' && value > 100) throw new HttpException('DISCOUNT_TOO_LARGE', 400);
    const threshold = Math.max(0, Number(process.env.PIN_DISCOUNT_THRESHOLD_PERCENT ?? 20));
    let exceeds = false;
    if (type === 'percent') {
      exceeds = value > threshold;
    } else {
      const subtotal = cart.lines.reduce((sum, line) => sum + line.unitPricePaisa * line.qty, 0);
      exceeds = subtotal > 0 && value > Math.round((subtotal * threshold) / 100);
    }
    if (exceeds && !this.pin.checkElevation(elevationToken, 'pos_sensitive')) {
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
    return cart;
  }

  async attachCustomer(tenantId: string, cartId: string, phone: string): Promise<Cart> {
    const cart = this.getCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    cart.customerPhone = phone;
    // FR-CRM-003: quick-add / quick-link the customer by phone.
    await this.customers.upsertByPhone(tenantId, { phone });
    return cart;
  }

  hold(tenantId: string, cartId: string): Cart {
    const cart = this.getCart(tenantId, cartId);
    if (cart.status === 'open') cart.status = 'held';
    return cart;
  }

  resume(tenantId: string, cartId: string): Cart {
    const cart = this.getCart(tenantId, cartId);
    if (cart.status === 'held') cart.status = 'open';
    return cart;
  }

  private totals(cart: Cart): { subtotalPaisa: number; discountPaisa: number; taxPaisa: number; taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[] } {
    const subtotalPaisa = cart.lines.reduce((sum, l) => sum + l.unitPricePaisa * l.qty, 0);
    let discountPaisa = 0;
    if (cart.discount) {
      discountPaisa = cart.discount.type === 'percent'
        ? Math.round((subtotalPaisa * cart.discount.value) / 100)
        : Math.min(cart.discount.value, subtotalPaisa);
    }
    const perClass = new Map<string, { rateBps: number; amountPaisa: number }>();
    for (const line of cart.lines) {
      const rateBps = TAX_RATES_BPS[line.taxClass] ?? 0;
      const existing = perClass.get(line.taxClass) ?? { rateBps, amountPaisa: 0 };
      existing.amountPaisa += Math.round((line.unitPricePaisa * line.qty * rateBps) / 10000);
      perClass.set(line.taxClass, existing);
    }
    const taxBreakdown = [...perClass.entries()].map(([taxClass, v]) => ({ taxClass, rateBps: v.rateBps, amountPaisa: v.amountPaisa }));
    const taxPaisa = taxBreakdown.reduce((sum, t) => sum + t.amountPaisa, 0);
    return { subtotalPaisa, discountPaisa, taxPaisa, taxBreakdown };
  }

  // FR-POS-005 / BR-04 / BR-05 / BR-09: atomic sale completion.
  // In production this runs in ONE database transaction (Architecture.md 6);
  // the in-memory version applies the same ordering and validation.
  async checkout(
    tenantId: string,
    cartId: string,
    payments: PaymentLine[],
    customerPhone: string | undefined,
    idempotencyKey: string | undefined,
    userId: string,
    redeemPoints = 0
  ): Promise<unknown> {
    // NFR-013: serve completed replays before touching cart state — the cart
    // is 'completed' by now, and the stored response is the truth.
    if (idempotencyKey) {
      const existing = await this.orders.getCheckoutReplay(tenantId, idempotencyKey);
      if (existing) return existing;
    }
    const cart = this.getCart(tenantId, cartId);
    if (cart.status !== 'open') throw new HttpException('CART_COMPLETED', 409);
    if (cart.lines.length === 0) throw new HttpException('CART_EMPTY', 400);

    const { subtotalPaisa, discountPaisa, taxPaisa, taxBreakdown } = this.totals(cart);
    const baseTotalPaisa = subtotalPaisa - discountPaisa + taxPaisa;
    const paidPaisa = payments.reduce((sum, p) => sum + p.amountPaisa, 0);

    // SEC-02: no gateway integration exists — never accept fabricated
    // card/e-wallet amounts (cash only until FR-PAY-001 lands).
    if (payments.some((p) => p.method !== 'cash') && process.env.GATEWAY_PROVIDER !== 'sandbox-capture') {
      throw new HttpException(
        { code: 'GATEWAY_UNAVAILABLE', message: 'Card and e-wallet payments are not enabled' },
        400
      );
    }

    // BR-05 / NFR-013: stock + order + invoice + payment commit atomically.
    let response: unknown = null;
    try {
      response = await this.uow.run(async () => {
        // NFR-013: the idempotency key is claimed inside the transaction and
        // persisted with the checkout result, so replays (even after a
        // restart) return the original response instead of double-selling.
        if (idempotencyKey) {
          const owned = await this.orders.tryClaimCheckout(tenantId, idempotencyKey);
          if (!owned) {
            const replay = await this.orders.getCheckoutReplay(tenantId, idempotencyKey);
            if (replay) return replay;
            throw new HttpException(
              { code: 'CHECKOUT_IN_PROGRESS', message: 'A checkout with this idempotency key is already in progress' },
              409
            );
          }
        }

        const phone = customerPhone ?? cart.customerPhone;

        // FR-CRM-005: redeem points as an order discount (atomic with the sale).
        let orderDiscountPaisa = discountPaisa;
        let totalPaisa = baseTotalPaisa;
        if (redeemPoints > 0) {
          if (!phone) {
            throw new HttpException({ code: 'POINTS_NEED_CUSTOMER', message: 'Attach a customer to redeem points' }, 400);
          }
          await this.loyalty.redeem(tenantId, phone, redeemPoints, 'redeem_order', cartId);
          const redeemedPaisa = redeemPoints * PAISA_PER_POINT;
          orderDiscountPaisa = discountPaisa + redeemedPaisa;
          totalPaisa = Math.max(0, baseTotalPaisa - redeemedPaisa);
        }
        if (paidPaisa < totalPaisa) {
          throw new HttpException(
            { code: 'INVALID_PAYMENT', message: 'Paid ' + paidPaisa + ' is less than total ' + totalPaisa },
            400
          );
        }

        const orderNumber = await this.orders.nextNumber(tenantId, 'ORD');
        for (const line of cart.lines) {
          const lookup = await this.catalog.findVariant(tenantId, line.variantId);
          if (!lookup || lookup.variant.stock < line.qty) {
            throw new HttpException(
              { code: 'STOCK_INSUFFICIENT', message: 'Not enough stock for ' + line.sku },
              409
            );
          }
        }
        for (const line of cart.lines) {
          await this.catalog.adjustStock(tenantId, line.variantId, -line.qty, 'sale', 'pos checkout', userId);
        }

        const now = new Date().toISOString();
        const order = await this.orders.addOrder({
          id: randomUUID(),
          tenantId,
          number: orderNumber,
      source: 'pos',
      status: 'confirmed',
      customerSnapshot: { phone: customerPhone ?? cart.customerPhone },
      subtotalPaisa,
      discountPaisa: orderDiscountPaisa,
      taxPaisa,
      shippingPaisa: 0,
      totalPaisa,
      paidPaisa,
      codFlag: false,
      payments,
      items: cart.lines.map((l) => ({
        variantId: l.variantId,
        name: l.name,
        sku: l.sku,
        qty: l.qty,
        unitPricePaisa: l.unitPricePaisa,
        discountPaisa: l.discountPaisa,
        taxPaisa: 0,
        status: 'deducted' as const, // BR-05: POS deducts at completion
        returnedQty: 0
      })),
      timeline: [{ status: 'confirmed', at: now, by: userId }],
      createdBy: userId,
      createdAt: now
    });

        const invoice = await this.orders.addInvoice({
          id: randomUUID(),
          tenantId,
          orderId: order.id,
          type: 'sale',
          number: await this.orders.nextNumber(tenantId, 'INV'),
          totalPaisa,
          taxBreakdown,
          voided: false,
          createdAt: now
        });
        // Payments must reference their invoice for reconciliation (M-13).
        await this.orders.attachInvoiceToPayments(tenantId, order.id, invoice.id);

        if (phone) {
          // FR-CRM-003: the sale feeds the customer's history, atomically.
          await this.customers.upsertByPhone(tenantId, { phone });
          await this.customers.touchOnOrder(tenantId, phone, totalPaisa);
          // FR-CRM-005: earn on the paid total (Rs 100 = 1 point).
          const earned = Math.floor(totalPaisa / EARN_DIVISOR_PAISA);
          if (earned > 0) {
            await this.loyalty.earn(tenantId, phone, earned, 'earn_order', cartId);
          }
        }

        const result = {
          order,
          invoice,
          receipt_url: null,
          change_due_paisa: paidPaisa - totalPaisa
        };
        if (idempotencyKey) {
          await this.orders.completeCheckout(tenantId, idempotencyKey, order.number, result);
        }
        return result;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'STOCK_INSUFFICIENT') {
        throw new HttpException({ code: 'STOCK_INSUFFICIENT', message: 'Not enough stock' }, 409);
      }
      if (message === 'INSUFFICIENT_POINTS') {
        throw new HttpException({ code: 'INSUFFICIENT_POINTS', message: 'Not enough loyalty points' }, 409);
      }
      throw err;
    }

    cart.status = 'completed';

    // Notifications + webhooks fire after the transaction commits
    // (outbox + workers in production).
    const completed = response as { order: { number: string; totalPaisa: number } };
    await this.webhooks.dispatch(tenantId, 'order.created', {
      order: completed.order.number,
      total_paisa: completed.order.totalPaisa
    });
    await this.notifications.send({
      tenantId,
      channel: 'sms',
      template: 'sale_completed',
      recipient: customerPhone ?? cart.customerPhone ?? 'shop',
      payload: { order: completed.order.number, total: completed.order.totalPaisa }
    });
    return response;
  }

  // FR-POS-006 / FR-INV-003 / BR-12: return with credit note and stock
  // restore. Refunds require a PIN-verified elevation token.
  async returnItems(
    tenantId: string,
    invoiceId: string,
    items: { variantId: string; qty: number; reason?: string }[],
    refundMethod: 'cash' | 'original',
    userId: string,
    elevationToken?: string
  ): Promise<{ credit_note: unknown; restored: boolean }> {
    if (!this.pin.checkElevation(elevationToken, 'pos_sensitive')) {
      throw new HttpException(
        { code: 'PIN_REQUIRED', message: 'Staff PIN required for returns and refunds', field: 'returns' },
        403
      );
    }
    return this.uow.run(async () => {
      const invoice = await this.orders.findInvoice(tenantId, invoiceId);
      if (!invoice || !invoice.orderId) throw new HttpException('INVOICE_NOT_FOUND', 404);
      const order = await this.orders.findOrder(tenantId, invoice.orderId);
      if (!order) throw new HttpException('ORDER_NOT_FOUND', 404);

      let amountPaisa = 0;
      for (const item of items) {
        const line = order.items.find((l) => l.variantId === item.variantId);
        if (!line) throw new HttpException('LINE_NOT_FOUND', 404);
        // BR-05: the sum of returns may never exceed the sold quantity.
        const remaining = line.qty - (line.returnedQty ?? 0);
        if (item.qty > remaining) throw new HttpException('RETURN_QTY_EXCEEDED', 409);
        await this.catalog.adjustStock(tenantId, item.variantId, item.qty, 'return', item.reason ?? 'pos return', userId);
        amountPaisa += line.unitPricePaisa * item.qty;
      }
      await this.orders.restoreOrderItems(tenantId, order.id, items);

      const note = await this.orders.addCreditNote({
        id: randomUUID(),
        tenantId,
        number: await this.orders.nextNumber(tenantId, 'CN'),
        invoiceNumber: invoice.number,
        amountPaisa,
        refundMethod,
        createdAt: new Date().toISOString()
      });
      await this.webhooks.dispatch(tenantId, 'order.refunded', {
        order: order.number,
        amount_paisa: amountPaisa
      });
      return { credit_note: note, restored: true };
    });
  }

  // FR-POS-007: end-of-day Z-report.
  async zReport(tenantId: string, from?: string, to?: string, staffId?: string): Promise<unknown> {
    const fromDate = from ? new Date(from) : new Date(new Date().setHours(0, 0, 0, 0));
    const toDate = to ? new Date(to) : new Date();
    const { orders, creditNotes } = await this.orders.report(tenantId, fromDate, toDate);
    const sales = orders.filter((o) => o.status !== 'cancelled');
    let cashPaisa = 0;
    const mix: Record<string, number> = {};
    for (const order of sales) {
      for (const p of order.payments) {
        mix[p.method] = (mix[p.method] ?? 0) + p.amountPaisa;
        if (p.method === 'cash') cashPaisa += p.amountPaisa;
      }
    }
    const refundsPaisa = creditNotes.reduce((sum, c) => sum + c.amountPaisa, 0);
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      staff_id: staffId ?? null,
      sales_count: sales.length,
      sales_paisa: sales.reduce((sum, o) => sum + o.totalPaisa, 0),
      refunds_count: creditNotes.length,
      refunds_paisa: refundsPaisa,
      cash_collected_paisa: cashPaisa,
      payment_mix: mix
    };
  }
}
