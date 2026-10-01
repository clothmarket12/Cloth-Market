import { Injectable } from '@nestjs/common';
import {
  CreditNoteRecord,
  InvoiceRecord,
  OrderRecord,
  OrdersRepository,
  TRANSITIONS
} from './orders.repository';

@Injectable()
export class InMemoryOrdersRepository extends OrdersRepository {
  private readonly orders: OrderRecord[] = [];
  private readonly invoices: InvoiceRecord[] = [];
  private readonly creditNotes: CreditNoteRecord[] = [];
  private readonly counters = new Map<string, number>();
  private readonly checkoutKeys = new Map<string, { orderNumber?: string; response?: unknown; createdAt: number }>();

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
    filters: { status?: string; q?: string; page?: number; pageSize?: number }
  ): Promise<{ data: OrderRecord[]; total: number }> {
    let list = this.orders.filter((o) => o.tenantId === tenantId);
    if (filters.status) list = list.filter((o) => o.status === filters.status);
    if (filters.q) {
      const q = filters.q.toLowerCase();
      list = list.filter(
        (o) => o.number.toLowerCase().includes(q) || o.items.some((i) => i.sku.toLowerCase().includes(q))
      );
    }
    list = [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const total = list.length;
    const size = Math.min(filters.pageSize || 20, 100);
    const page = Math.max(filters.page || 1, 1);
    return { data: list.slice((page - 1) * size, page * size), total };
  }

  async findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return this.orders.find((o) => o.tenantId === tenantId && o.id === orderId);
  }

  async findInvoice(tenantId: string, invoiceId: string): Promise<InvoiceRecord | undefined> {
    return this.invoices.find((i) => i.tenantId === tenantId && i.id === invoiceId);
  }

  async findInvoiceByOrder(tenantId: string, orderId: string): Promise<InvoiceRecord | undefined> {
    return this.invoices.find((i) => i.tenantId === tenantId && i.orderId === orderId);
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
    if (invoice.voided) throw new Error('ALREADY_VOIDED');
    invoice.voided = true;
    invoice.voidReason = reason;
    return invoice;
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
    for (const line of order.items) line.status = 'restored';
  }

  async attachInvoiceToPayments(tenantId: string, orderId: string, invoiceId: string): Promise<void> {
    const order = await this.findOrder(tenantId, orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    for (const p of order.payments) p.invoiceId = invoiceId;
  }

  async tryClaimCheckout(tenantId: string, key: string): Promise<boolean> {
    const k = tenantId + ':' + key;
    // L-09: prune expired keys (24 h) opportunistically.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [mk, v] of this.checkoutKeys) {
      if (v.createdAt < cutoff) this.checkoutKeys.delete(mk);
    }
    if (this.checkoutKeys.has(k)) return false;
    this.checkoutKeys.set(k, { createdAt: Date.now() });
    return true;
  }

  async getCheckoutReplay(tenantId: string, key: string): Promise<unknown | undefined> {
    return this.checkoutKeys.get(tenantId + ':' + key)?.response;
  }

  async completeCheckout(tenantId: string, key: string, orderNumber: string, response: unknown): Promise<void> {
    this.checkoutKeys.set(tenantId + ':' + key, { orderNumber, response, createdAt: Date.now() });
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

  async setPaidPaisa(tenantId: string, orderId: string, paidPaisa: number): Promise<OrderRecord | undefined> {
    const order = await this.findOrder(tenantId, orderId);
    if (order) order.paidPaisa = paidPaisa;
    return order;
  }

  async findOrderPublic(number: string, phone: string): Promise<OrderRecord | undefined> {
    return this.orders.find((o) => o.number === number && o.customerSnapshot?.phone === phone);
  }
}
