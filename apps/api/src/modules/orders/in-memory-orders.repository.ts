import { Injectable } from '@nestjs/common';
import {
  CreditNoteRecord,
  InvoiceRecord,
  OrderRecord,
  OrdersRepository,
  TRANSITIONS
} from './orders.repository';
import type { InvoicePdfData } from './invoice-pdf';

@Injectable()
export class InMemoryOrdersRepository extends OrdersRepository {
  private readonly orders: OrderRecord[] = [];
  private readonly invoices: InvoiceRecord[] = [];
  private readonly creditNotes: CreditNoteRecord[] = [];
  private readonly counters = new Map<string, number>();
  private readonly checkoutKeys = new Map<
    string,
    { orderNumber?: string; response?: unknown; requestHash?: string; completedAt?: number; createdAt: number }
  >();

  async nextNumber(tenantId: string, prefix: string): Promise<string> {
    const key = tenantId + ':' + prefix;
    const value = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, value);
    const year = new Date().getFullYear();
    return prefix + '-' + year + '-' + String(value).padStart(6, '0');
  }

  async addOrder(order: OrderRecord): Promise<OrderRecord> {
    this.orders.push(order);
    return order;
  }

  async addInvoice(invoice: InvoiceRecord): Promise<InvoiceRecord> {
    this.invoices.push(invoice);
    return invoice;
  }

  async addCreditNote(note: CreditNoteRecord): Promise<CreditNoteRecord> {
    this.creditNotes.push(note);
    return note;
  }

  async listOrders(
    tenantId: string,
    filters: { status?: string; q?: string; from?: string; to?: string; page?: number; pageSize?: number }
  ): Promise<{ data: OrderRecord[]; total: number }> {
    let list = this.orders.filter((o) => o.tenantId === tenantId);
    if (filters.status) list = list.filter((o) => o.status === filters.status);
    if (filters.q) {
      const q = filters.q.toLowerCase();
      // dash-10: phone-search parity with the TypeORM searchClause.
      list = list.filter(
        (o) =>
          o.number.toLowerCase().includes(q) ||
          (o.customerSnapshot?.phone ?? '').toLowerCase().includes(q) ||
          o.items.some((i) => i.sku.toLowerCase().includes(q))
      );
    }
    // dash-10: UTC-anchored inclusive day filters (mirrors the TypeORM
    // repository; the controller validates the YYYY-MM-DD shape).
    if (filters.from) {
      const fromMs = new Date(filters.from + 'T00:00:00.000Z').getTime();
      if (!Number.isNaN(fromMs)) list = list.filter((o) => new Date(o.createdAt).getTime() >= fromMs);
    }
    if (filters.to) {
      const toMs = new Date(filters.to + 'T23:59:59.999Z').getTime();
      if (!Number.isNaN(toMs)) list = list.filter((o) => new Date(o.createdAt).getTime() <= toMs);
    }
    list = [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const total = list.length;
    const rawSize = Number(filters.pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const rawPage = Number(filters.page);
    const page = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    return { data: list.slice((page - 1) * size, page * size), total };
  }

  async findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return this.orders.find((o) => o.tenantId === tenantId && o.id === orderId);
  }

  // In-memory store is single-threaded per process; locking is a no-op alias.
  async findOrderForUpdate(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return this.findOrder(tenantId, orderId);
  }

  async findInvoice(tenantId: string, invoiceId: string): Promise<InvoiceRecord | undefined> {
    const trimmed = (invoiceId ?? '').trim();
    return this.invoices.find(
      (i) => i.tenantId === tenantId && (i.id === trimmed || i.number.toUpperCase() === trimmed.toUpperCase())
    );
  }

  async findInvoiceByOrder(tenantId: string, orderId: string): Promise<InvoiceRecord | undefined> {
    return this.invoices.find((i) => i.tenantId === tenantId && i.orderId === orderId);
  }

  // FR-INV-003: in-memory fallback renders from the stored invoice record
  // with an empty item table (no DB joins available) — degrade, never crash.
  async findInvoicePdfData(tenantId: string, idOrNumber: string): Promise<InvoicePdfData | undefined> {
    const trimmed = (idOrNumber ?? '').trim();
    if (!trimmed) return undefined;
    let inv = this.invoices.find(
      (i) => i.tenantId === tenantId && i.number.toUpperCase() === trimmed.toUpperCase()
    );
    if (!inv) {
      inv = this.invoices.find((i) => i.tenantId === tenantId && i.id === trimmed);
    }
    if (!inv) return undefined;
    const order = inv.orderId
      ? this.orders.find((o) => o.tenantId === tenantId && o.id === inv.orderId)
      : undefined;
    return {
      invoice: { ...inv },
      shop: { name: 'ClothMarket Shop' },
      order: order
        ? {
            number: order.number,
            customerName: order.customerSnapshot.name,
            customerPhone: order.customerSnapshot.phone
          }
        : undefined,
      items: []
    };
  }

  async transition(
    tenantId: string,
    orderId: string,
    to: string,
    by: string,
    extra: { trackingNo?: string; reason?: string }
  ): Promise<OrderRecord> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    const allowed = TRANSITIONS[order.status] ?? [];
    if (!allowed.includes(to)) throw new Error('INVALID_TRANSITION');
    order.status = to as OrderRecord['status'];
    order.timeline.push({ status: to, at: new Date().toISOString(), by });
    if (extra.trackingNo) order.trackingNo = extra.trackingNo;
    return order;
  }

  async voidInvoice(tenantId: string, invoiceId: string, reason: string): Promise<InvoiceRecord> {
    const invoice = await this.findInvoice(tenantId, invoiceId);
    if (!invoice) throw new Error('INVOICE_NOT_FOUND');
    if (invoice.type !== 'sale') throw new Error('CANNOT_VOID_CREDIT_NOTE');
    if (invoice.voided) throw new Error('ALREADY_VOIDED');
    invoice.voided = true;
    invoice.voidReason = reason;
    return invoice;
  }

  async markPaymentsRefunded(tenantId: string, orderId: string): Promise<void> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) return;
    order.paidPaisa = 0;
  }

  async recordPayment(
    tenantId: string,
    orderId: string,
    payment: { method: 'cash' | 'card' | 'jazzcash' | 'easypaisa'; amountPaisa: number; gatewayRef?: string; invoiceId?: string }
  ): Promise<void> {
    if (payment.amountPaisa <= 0) return;
    const order = await this.findOrder(tenantId, orderId);
    if (!order || order.payments.length > 0) return;
    order.payments.push(payment);
  }

  async restoreOrderItems(tenantId: string, orderId: string, items: { variantId: string; qty: number }[]): Promise<void> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    for (const item of items) {
      const line = order.items.find((l) => l.variantId === item.variantId);
      if (!line) throw new Error('LINE_NOT_FOUND');
      line.returnedQty = (line.returnedQty ?? 0) + item.qty;
      if (line.returnedQty >= line.qty) line.status = 'restored';
    }
  }

  async markItemsRestored(tenantId: string, orderId: string): Promise<void> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    for (const line of order.items) {
      line.status = 'restored';
      line.returnedQty = line.qty;
    }
  }

  async attachInvoiceToPayments(tenantId: string, orderId: string, invoiceId: string): Promise<void> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    for (const p of order.payments) p.invoiceId = invoiceId;
  }

  async tryClaimCheckout(tenantId: string, key: string, requestHash?: string): Promise<boolean> {
    const k = tenantId + ':' + key;
    // L-09: prune expired keys (24 h) opportunistically.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [mk, v] of this.checkoutKeys) {
      if (v.createdAt < cutoff) this.checkoutKeys.delete(mk);
    }
    const existing = this.checkoutKeys.get(k);
    if (existing) {
      if (existing.requestHash && requestHash && existing.requestHash !== requestHash) {
        throw new Error('IDEMPOTENCY_KEY_REUSED');
      }
      return false;
    }
    this.checkoutKeys.set(k, { requestHash, createdAt: Date.now() });
    return true;
  }

  async getCheckoutReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined> {
    const entry = this.checkoutKeys.get(tenantId + ':' + key);
    if (!entry) return undefined;
    if (entry.requestHash && requestHash && entry.requestHash !== requestHash) {
      throw new Error('IDEMPOTENCY_KEY_REUSED');
    }
    if (!entry.completedAt) return undefined;
    return entry.response;
  }

  async getCheckoutStatus(
    tenantId: string,
    key: string
  ): Promise<{ status: 'completed' | 'in_progress' | 'not_found'; response?: unknown }> {
    const entry = this.checkoutKeys.get(tenantId + ':' + key);
    if (!entry) return { status: 'not_found' };
    if (!entry.completedAt || !entry.response) return { status: 'in_progress' };
    return { status: 'completed', response: entry.response };
  }

  async releaseCheckout(tenantId: string, key: string): Promise<void> {
    const entry = this.checkoutKeys.get(tenantId + ':' + key);
    if (entry && !entry.completedAt) {
      this.checkoutKeys.delete(tenantId + ':' + key);
    }
  }

  async completeCheckout(
    tenantId: string,
    key: string,
    orderNumber: string,
    response: unknown,
    requestHash?: string
  ): Promise<void> {
    const k = tenantId + ':' + key;
    const prev = this.checkoutKeys.get(k);
    this.checkoutKeys.set(k, {
      orderNumber,
      response,
      requestHash: requestHash ?? prev?.requestHash,
      completedAt: Date.now(),
      createdAt: prev?.createdAt ?? Date.now()
    });
  }

  async report(tenantId: string, from: Date, to: Date): Promise<{ orders: OrderRecord[]; creditNotes: CreditNoteRecord[] }> {
    const inRange = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= from.getTime() && t <= to.getTime();
    };
    return {
      orders: this.orders.filter((o) => o.tenantId === tenantId && inRange(o.createdAt)),
      creditNotes: this.creditNotes.filter((c) => c.tenantId === tenantId && inRange(c.createdAt))
    };
  }

  async setCommission(tenantId: string, orderId: string, commissionPaisa: number): Promise<OrderRecord | undefined> {
    const order = await this.findOrder(tenantId, orderId);
    if (order) order.commissionPaisa = commissionPaisa;
    return order;
  }

  async setLoyaltyRedeemedPaisa(tenantId: string, orderId: string, paisa: number): Promise<void> {
    const o = this.orders.find((x) => x.id === orderId && x.tenantId === tenantId);
    if (o) (o as unknown as { loyaltyRedeemedPaisa?: number }).loyaltyRedeemedPaisa = Math.max(0, Math.floor(paisa));
  }

  async setPaidPaisa(tenantId: string, orderId: string, paidPaisa: number): Promise<OrderRecord | undefined> {
    const order = await this.findOrder(tenantId, orderId);
    if (order) order.paidPaisa = paidPaisa;
    return order;
  }

  async findOrderPublic(number: string, phone: string): Promise<OrderRecord | undefined> {
    return this.orders.find((o) => o.number === number && o.customerSnapshot?.phone === phone);
  }
}
