import { Injectable } from '@nestjs/common';
import { getPktDayRange, toPktDateKey } from '@clothmarket/shared';
import {
  CreditNoteRecord,
  InvoiceRecord,
  OrderRecord,
  OrderSummaryRow,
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
    // SYS-UX-004: PKT-anchored inclusive day filters (mirrors the TypeORM
    // repository; the controller validates the YYYY-MM-DD shape). The
    // dashboard sends bare YYYY-MM-DD, so expand it with getPktDayRange
    // (UTC+5 boundaries) to match ReportsService.window and the Today KPIs.
    if (filters.from) {
      const m = /^\d{4}-\d{2}-\d{2}$/.test(filters.from.trim());
      const fromMs = m
        ? getPktDayRange(filters.from, filters.from).fromDate.getTime()
        : new Date(filters.from).getTime();
      if (!Number.isNaN(fromMs)) list = list.filter((o) => new Date(o.createdAt).getTime() >= fromMs);
    }
    if (filters.to) {
      const m = /^\d{4}-\d{2}-\d{2}$/.test(filters.to.trim());
      const toMs = m
        ? getPktDayRange(filters.to, filters.to).toDate.getTime()
        : new Date(filters.to).getTime();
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
    if (!order) return;
    // SYS3-API-004: parity with the TypeORM repository — a byte-identical
    // re-record is a retry no-op; a differing second payment throws.
    const existing = order.payments[0];
    if (existing) {
      if (existing.method === payment.method && existing.amountPaisa === payment.amountPaisa) return;
      throw new Error('PAYMENT_ALREADY_RECORDED');
    }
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
    // L-09 + AUD-C4-015: prune opportunistically with completion-aware TTLs
    // matching the TypeORM path — 24h for incomplete claims (they only block
    // retries), 30 days for completed claims (the replay source).
    const now = Date.now();
    for (const [mk, v] of this.checkoutKeys) {
      const ttl = v.completedAt !== undefined ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
      if (now - v.createdAt > ttl) this.checkoutKeys.delete(mk);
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

  // PERF-003 parity: same scalars the TypeORM reportSummary projects, derived
  // from the rich in-memory records (the in-memory store has no row cost).
  async reportSummary(
    tenantId: string,
    from: Date,
    to: Date
  ): Promise<{ orders: OrderSummaryRow[]; creditNotes: CreditNoteRecord[] }> {
    const { orders, creditNotes } = await this.report(tenantId, from, to);
    return {
      orders: orders.map((o) => ({
        id: o.id,
        number: o.number,
        source: o.source,
        status: o.status,
        totalPaisa: o.totalPaisa,
        paidPaisa: o.paidPaisa,
        commissionPaisa: o.commissionPaisa ?? 0,
        codFlag: o.codFlag,
        paymentMethod: o.payments[0]?.method,
        createdAt: o.createdAt
      })),
      creditNotes
    };
  }

  // PERF-003 parity: the in-memory implementations reproduce the OLD JS
  // algorithm run over report() output, pinning the parity contract for the
  // SQL implementations (unit.spec.ts asserts both agree).
  async salesAggregates(tenantId: string, from: Date, to: Date) {
    const { orders, creditNotes } = await this.report(tenantId, from, to);
    const sales = orders.filter((o) => o.status !== 'cancelled');
    const mix: Record<string, number> = {};
    for (const o of sales) {
      for (const p of o.payments) mix[p.method] = (mix[p.method] ?? 0) + p.amountPaisa;
    }
    const refunds: Record<string, number> = {};
    for (const cn of creditNotes) {
      // rpt-02 (6.42): resolve the source order's first payment without the
      // in-window gate — a refund issued this period for an older order must
      // attribute to that order's real method, not fall back to 'cash'.
      const targetOrder = cn.orderId
        ? (sales.find((o) => o.id === cn.orderId) ??
          this.orders.find((o) => o.id === cn.orderId && o.tenantId === tenantId))
        : undefined;
      const method =
        cn.refundMethod === 'cash' ? 'cash' : (targetOrder?.payments?.[0]?.method ?? 'cash');
      refunds[method] = (refunds[method] ?? 0) + cn.amountPaisa;
    }
    return {
      salesPaisa: sales.reduce((sum, o) => sum + o.totalPaisa, 0),
      orders: sales.length,
      paymentMix: Object.keys(mix).sort().map((method) => ({ method, amountPaisa: mix[method] })),
      refundsPaisa: Object.values(refunds).reduce((s, v) => s + v, 0),
      refundsByMethod: Object.keys(refunds).sort().map((method) => ({ method, amountPaisa: refunds[method] }))
    };
  }

  async salesTrend(tenantId: string, from: Date, to: Date) {
    const { orders, creditNotes } = await this.report(tenantId, from, to);
    const byDay = new Map<string, { salesPaisa: number; orders: number; refundsPaisa: number }>();
    for (const o of orders) {
      if (o.status === 'cancelled') continue;
      const key = toPktDateKey(new Date(o.createdAt));
      const b = byDay.get(key) ?? { salesPaisa: 0, orders: 0, refundsPaisa: 0 };
      b.salesPaisa += o.totalPaisa;
      b.orders += 1;
      byDay.set(key, b);
    }
    for (const cn of creditNotes) {
      const key = toPktDateKey(new Date(cn.createdAt));
      const b = byDay.get(key) ?? { salesPaisa: 0, orders: 0, refundsPaisa: 0 };
      b.refundsPaisa += cn.amountPaisa;
      byDay.set(key, b);
    }
    return Array.from(byDay.entries())
      .map(([date, v]) => ({ date, salesPaisa: v.salesPaisa, orders: v.orders, refundsPaisa: v.refundsPaisa }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  async countSalesOrders(tenantId: string, from: Date, to: Date): Promise<number> {
    const { orders } = await this.report(tenantId, from, to);
    return orders.filter((o) => o.status !== 'cancelled').length;
  }

  async posAggregates(tenantId: string, from: Date, to: Date, staffId?: string) {
    const { orders, creditNotes } = await this.report(tenantId, from, to);
    const sales = orders.filter(
      (o) => o.source === 'pos' && o.status !== 'cancelled' && (!staffId || o.createdBy === staffId)
    );
    const salesOrderIds = new Set(sales.map((o) => o.id));
    const scopedCreditNotes = creditNotes.filter(
      (c) => (!c.orderId && !staffId) || (c.orderId && salesOrderIds.has(c.orderId))
    );
    const mix: Record<string, number> = {};
    for (const o of sales) {
      for (const p of o.payments) mix[p.method] = (mix[p.method] ?? 0) + p.amountPaisa;
    }
    const refunds: Record<string, number> = {};
    for (const cn of scopedCreditNotes) {
      const targetOrder = cn.orderId ? sales.find((o) => o.id === cn.orderId) : undefined;
      const method =
        cn.refundMethod === 'cash' ? 'cash' : (targetOrder?.payments?.[0]?.method ?? 'cash');
      refunds[method] = (refunds[method] ?? 0) + cn.amountPaisa;
    }
    return {
      salesPaisa: sales.reduce((sum, o) => sum + o.totalPaisa, 0),
      orders: sales.length,
      paymentMix: Object.keys(mix).sort().map((method) => ({ method, amountPaisa: mix[method] })),
      refundsCount: scopedCreditNotes.length,
      refundsPaisa: scopedCreditNotes.reduce((sum, c) => sum + c.amountPaisa, 0),
      refundsByMethod: Object.keys(refunds).sort().map((method) => ({ method, amountPaisa: refunds[method] }))
    };
  }

  async codRows(tenantId: string, from: Date, to: Date) {
    const { orders } = await this.report(tenantId, from, to);
    const codOrders = orders.filter((o) => o.codFlag && o.status === 'delivered');
    // The in-memory store has no shipments model, so the collected amount
    // falls back to min(max(paid, 0), total) — the same fallback the old
    // in-memory codReport used when no DataSource was injected.
    const rows = codOrders
      .map((o) => {
        const collected = Math.max(0, Math.min(o.paidPaisa, o.totalPaisa));
        return {
          number: o.number,
          source: o.source,
          createdAt: o.createdAt,
          totalPaisa: o.totalPaisa,
          paidPaisa: o.paidPaisa,
          collectedPaisa: collected
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    const refunds = rows.map((r) => Math.max(0, r.collectedPaisa - Math.max(0, r.paidPaisa)));
    const outstanding = rows.map((r) => Math.max(0, r.totalPaisa - r.collectedPaisa));
    return {
      rows,
      totals: {
        orders: rows.length,
        totalPaisa: rows.reduce((s, r) => s + r.totalPaisa, 0),
        collectedPaisa: rows.reduce((s, r) => s + r.collectedPaisa, 0),
        refundsPaisa: refunds.reduce((s, v) => s + v, 0),
        outstandingPaisa: outstanding.reduce((s, v) => s + v, 0)
      }
    };
  }

  async *streamSalesRows(
    tenantId: string,
    from: Date,
    to: Date
  ): AsyncIterable<{ number: string; source: string; status: string; totalPaisa: number; paidPaisa: number; createdAt: string }> {
    const { orders } = await this.report(tenantId, from, to);
    for (const o of orders) {
      if (o.status === 'cancelled') continue;
      yield {
        number: o.number,
        source: o.source,
        status: o.status,
        totalPaisa: o.totalPaisa,
        paidPaisa: o.paidPaisa,
        createdAt: o.createdAt
      };
    }
  }

  async *streamStatementSourceRows(
    tenantId: string,
    from: Date,
    to: Date
  ): AsyncIterable<{
    number: string;
    source: string;
    createdAt: string;
    method: string;
    codFlag: boolean;
    grossPaisa: number;
    refundsPaisa: number;
    commissionPaisa: number;
  }> {
    const { orders, creditNotes } = await this.report(tenantId, from, to);
    const refundsByOrder = new Map<string, number>();
    for (const cn of creditNotes) {
      if (!cn.orderId) continue;
      refundsByOrder.set(cn.orderId, (refundsByOrder.get(cn.orderId) ?? 0) + cn.amountPaisa);
    }
    for (const o of orders) {
      if (o.status === 'cancelled') continue;
      yield {
        number: o.number,
        source: o.source,
        createdAt: o.createdAt,
        method: o.payments[0]?.method ?? (o.codFlag ? 'cod' : ''),
        codFlag: o.codFlag,
        grossPaisa: o.totalPaisa,
        refundsPaisa: refundsByOrder.get(o.id) ?? 0,
        commissionPaisa: o.commissionPaisa ?? 0
      };
    }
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

  async setLoyaltyRedeemedPoints(tenantId: string, orderId: string, points: number): Promise<void> {
    const o = this.orders.find((x) => x.id === orderId && x.tenantId === tenantId);
    if (o) o.loyaltyRedeemedPoints = Math.max(0, Math.floor(points));
  }

  // SYS2-backend-api-006: exact points awarded at sale (parity with TypeORM).
  async setLoyaltyEarnedPoints(tenantId: string, orderId: string, points: number): Promise<void> {
    const o = this.orders.find((x) => x.id === orderId && x.tenantId === tenantId);
    if (o) o.loyaltyEarnedPoints = Math.max(0, Math.floor(points));
  }

  async setPaidPaisa(tenantId: string, orderId: string, paidPaisa: number): Promise<OrderRecord | undefined> {
    const order = await this.findOrder(tenantId, orderId);
    if (order) order.paidPaisa = paidPaisa;
    return order;
  }

  // SYS3-FIN-001: parity with the TypeORM repository — prorated commission
  // reversal on refund.
  async reverseCommission(tenantId: string, orderId: string, refundPaisa: number, collectedPaisa?: number): Promise<number> {
    if (!Number.isFinite(refundPaisa) || refundPaisa <= 0) return 0;
    const order = await this.findOrder(tenantId, orderId);
    if (!order) return 0;
    const commission = order.commissionPaisa ?? 0;
    if (commission <= 0) return 0;
    const paid = Math.max(order.paidPaisa, 0);
    // SYS3-FIN-001: prefer the caller's pre-refund snapshot.
    const basis =
      typeof collectedPaisa === 'number' && Number.isFinite(collectedPaisa) && collectedPaisa > 0
        ? collectedPaisa
        : paid > 0
          ? paid
          : Math.max(order.totalPaisa, 1);
    const reversal = Math.min(commission, Math.max(0, Math.round((commission * refundPaisa) / basis)));
    if (reversal <= 0) return 0;
    order.commissionPaisa = Math.max(0, commission - reversal);
    return reversal;
  }

  async findOrderPublic(number: string, phone: string): Promise<OrderRecord | undefined> {
    return this.orders.find((o) => o.number === number && o.customerSnapshot?.phone === phone);
  }
}
