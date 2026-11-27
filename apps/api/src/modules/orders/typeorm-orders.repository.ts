import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { withTx } from '../../database/tx-context';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { InvoiceEntity } from './entities/invoice.entity';
import { OrderItemEntity } from './entities/order-item.entity';
import { OrderEntity } from './entities/order.entity';
import { PaymentEntity } from './entities/payment.entity';
import {
  CreditNoteRecord,
  InvoiceRecord,
  OrderLineRecord,
  OrderRecord,
  OrdersRepository,
  PaymentLineRecord,
  TRANSITIONS
} from './orders.repository';
import type { InvoicePdfData, InvoicePdfLineItem, InvoicePdfOrderInfo, InvoicePdfShop } from './invoice-pdf';

@Injectable()
export class TypeOrmOrdersRepository extends OrdersRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private async scope(em: EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  private static sequenceFromNumber(number: string): number {
    const parts = number.split('-');
    return parseInt(parts[parts.length - 1], 10) || 0;
  }

  // BR-05: already-returned quantities per order item (order_item_returns).
  private async returnedQtyMap(em: EntityManager, items: { id: string }[]): Promise<Map<string, number>> {
    const ids = items.map((i) => i.id);
    if (ids.length === 0) return new Map();
    const rows: { order_item_id: string; returned_qty: number }[] = await em.query(
      'SELECT order_item_id::text AS order_item_id, returned_qty FROM order_item_returns WHERE order_item_id = ANY($1::uuid[])',
      [ids]
    );
    return new Map(rows.map((r) => [r.order_item_id, Number(r.returned_qty)]));
  }

  async setLoyaltyRedeemedPaisa(tenantId: string, orderId: string, paisa: number): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        `UPDATE orders SET loyalty_redeemed_paisa = $1 WHERE id = $2::uuid AND tenant_id = $3`,
        [Math.max(0, Math.floor(paisa)), orderId, tenantId]
      );
    });
  }

  private orderToRecord(o: OrderEntity, returned?: Map<string, number>): OrderRecord {
    return {
      id: o.id,
      tenantId: o.tenantId,
      number: o.number,
      source: o.source as OrderRecord['source'],
      status: o.status as OrderRecord['status'],
      customerSnapshot: o.customerSnapshot ?? {},
      subtotalPaisa: o.subtotalPaisa,
      discountPaisa: o.discountPaisa,
      taxPaisa: o.taxPaisa,
      shippingPaisa: o.shippingPaisa,
      totalPaisa: o.totalPaisa,
      paidPaisa: o.paidPaisa,
      codFlag: o.codFlag,
      payments: (o.payments ?? []).map((p) => ({
        method: p.method as PaymentLineRecord['method'],
        amountPaisa: p.amountPaisa,
        gatewayRef: p.gatewayRef ?? undefined
      })),
      items: (o.items ?? []).map((i) => ({
        variantId: i.variantId,
        name: i.nameSnapshot,
        sku: i.skuSnapshot,
        qty: i.qty,
        unitPricePaisa: i.unitPricePaisa,
        discountPaisa: i.discountPaisa,
        taxPaisa: i.taxPaisa,
        status: i.status as OrderLineRecord['status'],
        returnedQty: returned?.get(i.id) ?? i.returnedQty ?? 0
      })),
      timeline: o.timeline ?? [],
      trackingNo: o.trackingNo ?? undefined,
      commissionPaisa: o.commissionPaisa ?? undefined,
      loyaltyRedeemedPaisa: o.loyaltyRedeemedPaisa ?? 0,
      createdBy: o.createdBy ?? undefined,
      createdAt: o.createdAt.toISOString()
    };
  }

  private invoiceToRecord(i: InvoiceEntity): InvoiceRecord {
    return {
      id: i.id,
      tenantId: i.tenantId,
      orderId: i.orderId ?? undefined,
      type: i.type as InvoiceRecord['type'],
      number: i.number,
      totalPaisa: i.totalPaisa,
      taxBreakdown: i.taxBreakdown ?? [],
      voided: i.voided,
      voidReason: i.voidReason ?? undefined,
      createdAt: i.createdAt.toISOString()
    };
  }

  async nextNumber(tenantId: string, prefix: string): Promise<string> {
    const kind = prefix === 'ORD' ? 'order' : prefix === 'INV' ? 'invoice' : 'credit_note';
    return withTx(this.dataSource, async (em) => {
      let effectivePrefix = prefix;
      if (prefix === 'INV') {
        // F-055: Respect configured tenant invoice_prefix when generating sale invoices.
        try {
          const tRows: { p: string }[] = await em.query(
            "SELECT COALESCE(NULLIF(TRIM(invoice_prefix), ''), 'INV') AS p FROM tenants WHERE id = $1 LIMIT 1",
            [tenantId]
          );
          if (tRows[0]?.p) effectivePrefix = tRows[0].p.toUpperCase();
        } catch {
          effectivePrefix = 'INV';
        }
      }
      const rows: { seq: string }[] = await em.query('SELECT next_tenant_seq($1, $2) AS seq', [tenantId, kind]);
      const seq = Number(rows[0].seq);
      const year = new Date().getFullYear();
      return effectivePrefix + '-' + year + '-' + String(seq).padStart(6, '0');
    });
  }

  async addOrder(order: OrderRecord): Promise<OrderRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, order.tenantId);
      const now = new Date();
      // F-58: Populate orders.customer_id when a matching customer exists for the phone.
      let customerId: string | null = null;
      if (order.customerSnapshot?.phone) {
        const custRows: { id: string }[] = await em.query(
          `SELECT id::text AS id FROM customers
           WHERE tenant_id = $1
             AND (phone = $2 OR normalize_pk_phone(phone) = normalize_pk_phone($2))
           LIMIT 1`,
          [order.tenantId, order.customerSnapshot.phone]
        );
        customerId = custRows[0]?.id ?? null;
      }

      const entity = em.create(OrderEntity, {
        id: order.id,
        tenantId: order.tenantId,
        number: order.number,
        source: order.source,
        status: order.status,
        customerId,
        customerSnapshot: order.customerSnapshot,
        subtotalPaisa: order.subtotalPaisa,
        discountPaisa: order.discountPaisa,
        taxPaisa: order.taxPaisa,
        shippingPaisa: order.shippingPaisa,
        totalPaisa: order.totalPaisa,
        paidPaisa: order.paidPaisa,
        codFlag: order.codFlag,
        timeline: order.timeline,
        trackingNo: order.trackingNo ?? null,
        trackingToken: order.trackingToken ?? null,
        commissionPaisa: order.commissionPaisa ?? null,
        createdBy: UUID_RE.test(order.createdBy ?? '') ? order.createdBy : null,
        createdAt: now,
        updatedAt: now
      });
      await em.save(entity);
      for (const item of order.items) {
        await em.save(
          em.create(OrderItemEntity, {
            id: randomUUID(),
            orderId: order.id,
            variantId: item.variantId,
            tenantId: order.tenantId,
            nameSnapshot: item.name,
            skuSnapshot: item.sku,
            qty: item.qty,
            unitPricePaisa: item.unitPricePaisa,
            discountPaisa: item.discountPaisa,
            taxPaisa: item.taxPaisa,
            status: item.status,
            createdAt: now
          })
        );
      }
      for (const p of order.payments) {
        await em.save(
          em.create(PaymentEntity, {
            id: randomUUID(),
            tenantId: order.tenantId,
            invoiceId: null,
            orderId: order.id,
            method: p.method,
            gatewayRef: p.gatewayRef ?? null,
            amountPaisa: p.amountPaisa,
            status: 'paid',
            capturedAt: now,
            refunds: [],
            idempotencyKey: randomUUID(),
            createdAt: now
          })
        );
      }
      const saved = await em.getRepository(OrderEntity).findOne({
        where: { id: order.id, tenantId: order.tenantId },
        relations: { items: true, payments: true }
      });
      return this.orderToRecord(saved!);
    });
  }

  async addInvoice(invoice: InvoiceRecord): Promise<InvoiceRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, invoice.tenantId);
      const entity = em.create(InvoiceEntity, {
        id: invoice.id,
        tenantId: invoice.tenantId,
        orderId: invoice.orderId ?? null,
        type: invoice.type,
        number: invoice.number,
        sequence: TypeOrmOrdersRepository.sequenceFromNumber(invoice.number),
        totalPaisa: invoice.totalPaisa,
        taxBreakdown: invoice.taxBreakdown,
        pdfUrl: null,
        voided: invoice.voided,
        voidReason: invoice.voidReason ?? null,
        createdBy: null,
        createdAt: new Date()
      });
      await em.save(entity);
      return this.invoiceToRecord(entity);
    });
  }

  async addCreditNote(note: CreditNoteRecord): Promise<CreditNoteRecord> {
    const invoice = await this.addInvoice({
      id: note.id,
      tenantId: note.tenantId,
      orderId: note.orderId,
      type: 'credit',
      number: note.number,
      totalPaisa: note.amountPaisa,
      taxBreakdown: [{ taxClass: 'refund:' + note.refundMethod, rateBps: 0, amountPaisa: note.amountPaisa }],
      voided: false,
      createdAt: note.createdAt
    });
    if (note.orderId) {
      await withTx(this.dataSource, async (em) => {
        await this.scope(em, note.tenantId);
        await em.query(
          `UPDATE payments
           SET refunds = COALESCE(refunds, '[]'::jsonb) || $3::jsonb
           WHERE tenant_id = $1 AND order_id = $2`,
          [
            note.tenantId,
            note.orderId,
            JSON.stringify([{ creditNoteId: note.id, amountPaisa: note.amountPaisa, method: note.refundMethod, at: note.createdAt }])
          ]
        );
      });
    }
    return {
      id: invoice.id,
      tenantId: invoice.tenantId,
      orderId: note.orderId,
      number: invoice.number,
      invoiceNumber: note.invoiceNumber,
      amountPaisa: invoice.totalPaisa,
      refundMethod: note.refundMethod,
      createdAt: invoice.createdAt
    };
  }

  async listOrders(
    tenantId: string,
    filters: { status?: string; q?: string; from?: string; to?: string; page?: number; pageSize?: number }
  ): Promise<{ data: OrderRecord[]; total: number }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rawSize = Number(filters.pageSize);
      const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
      const rawPage = Number(filters.page);
      const page = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);

      const searchClause =
        "(o.number ILIKE :q OR o.customer_snapshot->>'phone' ILIKE :q OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.sku_snapshot ILIKE :q))";

      const countQb = em.getRepository(OrderEntity).createQueryBuilder('o').where('o.tenantId = :tenantId', { tenantId });
      if (filters.status) countQb.andWhere('o.status = :status', { status: filters.status });
      if (filters.q) {
        countQb.andWhere(searchClause, { q: '%' + filters.q + '%' });
      }
      // dash-10: UTC-anchored inclusive calendar-day boundaries (from 00:00Z,
      // to 23:59:59.999Z — the controller validates the YYYY-MM-DD shape; no
      // shop timezone exists, so the contract is explicitly UTC).
      if (filters.from) countQb.andWhere('o.createdAt >= :fromDate', { fromDate: new Date(filters.from + 'T00:00:00.000Z') });
      if (filters.to) countQb.andWhere('o.createdAt <= :toDate', { toDate: new Date(filters.to + 'T23:59:59.999Z') });
      const total = await countQb.getCount();

      // F-49: Use EXISTS subquery for SKU filter instead of filtering the joined alias `i`,
      // so all order_items of matching orders are returned intact.
      const qb = em
        .getRepository(OrderEntity)
        .createQueryBuilder('o')
        .leftJoinAndSelect('o.items', 'i')
        .leftJoinAndSelect('o.payments', 'p')
        .where('o.tenantId = :tenantId', { tenantId })
        .orderBy('o.createdAt', 'DESC')
        .skip((page - 1) * size)
        .take(size);
      if (filters.status) qb.andWhere('o.status = :status', { status: filters.status });
      if (filters.q) {
        qb.andWhere(searchClause, { q: '%' + filters.q + '%' });
      }
      if (filters.from) qb.andWhere('o.createdAt >= :fromDate', { fromDate: new Date(filters.from + 'T00:00:00.000Z') });
      if (filters.to) qb.andWhere('o.createdAt <= :toDate', { toDate: new Date(filters.to + 'T23:59:59.999Z') });
      const rows = await qb.getMany();
      const returned = await this.returnedQtyMap(em, rows.flatMap((o) => o.items ?? []));
      return { data: rows.map((o) => this.orderToRecord(o, returned)), total };
    });
  }

  async findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const o = await em.getRepository(OrderEntity).findOne({
        where: { id: orderId, tenantId },
        relations: { items: true, payments: true }
      });
      if (!o) return undefined;
      return this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? []));
    });
  }

  // Locking read used by return flows: serializes concurrent returns on the
  // same order so the returnedQty map is authoritative before stock changes.
  async findOrderForUpdate(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // TypeORM's relation LEFT JOINs cannot carry FOR UPDATE (Postgres
      // rejects locks on the nullable side), so lock the row directly.
      const locked: { id: string }[] = await em.query(
        'SELECT id::text AS id FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [orderId, tenantId]
      );
      if (!locked || locked.length === 0) return undefined;
      const o = await em.getRepository(OrderEntity).findOne({
        where: { id: orderId, tenantId },
        relations: { items: true, payments: true }
      });
      if (!o) return undefined;
      return this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? []));
    });
  }

  async findInvoice(tenantId: string, invoiceId: string): Promise<InvoiceRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const trimmed = (invoiceId ?? '').trim();
      const where = UUID_RE.test(trimmed)
        ? { id: trimmed, tenantId }
        : { number: trimmed.toUpperCase(), tenantId };
      const i = await em.getRepository(InvoiceEntity).findOne({ where });
      return i ? this.invoiceToRecord(i) : undefined;
    });
  }

  async findInvoiceByOrder(tenantId: string, orderId: string): Promise<InvoiceRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const i = await em.getRepository(InvoiceEntity).findOne({ where: { orderId, tenantId } });
      return i ? this.invoiceToRecord(i) : undefined;
    });
  }

  // FR-INV-003: invoice + shop + customer + line items for the A4 PDF.
  // Resolution order per the fixed contract: number first, then uuid id.
  // Credit notes may reference an invoice without items — render what exists.
  async findInvoicePdfData(tenantId: string, idOrNumber: string): Promise<InvoicePdfData | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const trimmed = (idOrNumber ?? '').trim();
      if (!trimmed) return undefined;

      let inv = await em.getRepository(InvoiceEntity).findOne({
        where: { number: trimmed.toUpperCase(), tenantId }
      });
      if (!inv && UUID_RE.test(trimmed)) {
        inv = await em.getRepository(InvoiceEntity).findOne({ where: { id: trimmed, tenantId } });
      }
      if (!inv) return undefined;
      const invoice = this.invoiceToRecord(inv);

      // Tenants is a public registry (not RLS-scoped) — same pattern as the
      // shop-name resolution in orders.controller.ts. Best effort: keep the
      // default shop name when the lookup fails.
      let shop: InvoicePdfShop = { name: 'ClothMarket Shop' };
      try {
        const tRows: { name: string; settings: Record<string, unknown> | null }[] = await em.query(
          'SELECT name, settings FROM tenants WHERE id = $1 LIMIT 1',
          [tenantId]
        );
        const t = tRows[0];
        if (t) {
          shop = { name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : 'ClothMarket Shop' };
          const s = t.settings && typeof t.settings === 'object' ? t.settings : {};
          const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
          shop.address = str(s.address) ?? str(s['address']);
          shop.city = str(s.city) ?? str(s['city']);
          shop.phone = str(s.phone) ?? str(s['phone']);
        }
      } catch {
        /* keep default shop name */
      }

      let order: InvoicePdfOrderInfo | undefined;
      let items: InvoicePdfLineItem[] = [];
      if (inv.orderId) {
        const oRows: {
          number: string;
          customer_name: string | null;
          customer_phone: string | null;
        }[] = await em.query(
          `SELECT o.number,
                  COALESCE(NULLIF(o.customer_snapshot->>'name', ''), c.name) AS customer_name,
                  COALESCE(NULLIF(o.customer_snapshot->>'phone', ''), c.phone) AS customer_phone
           FROM orders o
           LEFT JOIN customers c ON c.id = o.customer_id
           WHERE o.id = $1 AND o.tenant_id = $2
           LIMIT 1`,
          [inv.orderId, tenantId]
        );
        if (oRows[0]) {
          order = {
            number: oRows[0].number,
            customerName: oRows[0].customer_name ?? undefined,
            customerPhone: oRows[0].customer_phone ?? undefined
          };
        }

        // Live product/variant names with the order-time snapshot as fallback.
        const itemRows: { name: string; sku: string; qty: number; unit_price_paisa: string | number }[] =
          await em.query(
            `SELECT COALESCE(NULLIF(p.name, ''), oi.name_snapshot) AS name,
                    COALESCE(NULLIF(v.sku, ''), oi.sku_snapshot) AS sku,
                    oi.qty,
                    oi.unit_price_paisa
             FROM order_items oi
             LEFT JOIN variants v ON v.id = oi.variant_id
             LEFT JOIN products p ON p.id = v.product_id
             WHERE oi.order_id = $1 AND oi.tenant_id = $2
             ORDER BY oi.created_at, oi.id`,
            [inv.orderId, tenantId]
          );
        items = itemRows.map((r) => ({
          name: typeof r.name === 'string' ? r.name : '',
          sku: typeof r.sku === 'string' ? r.sku : '',
          qty: Number(r.qty),
          unitPricePaisa: Number(r.unit_price_paisa)
        }));
      }
      return { invoice, shop, order, items };
    });
  }

  async transition(
    tenantId: string,
    orderId: string,
    to: string,
    by: string,
    extra: { trackingNo?: string; reason?: string }
  ): Promise<OrderRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // F-004: Serialize concurrent status transitions with FOR UPDATE so concurrent
      // cancellations or returns cannot double-restore inventory or loyalty points.
      const locked: { id: string }[] = await em.query(
        'SELECT id::text AS id FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [orderId, tenantId]
      );
      if (locked.length === 0) throw new Error('ORDER_NOT_FOUND');
      const o = await em.getRepository(OrderEntity).findOne({
        where: { id: orderId, tenantId },
        relations: { items: true, payments: true }
      });
      if (!o) throw new Error('ORDER_NOT_FOUND');
      const allowed = TRANSITIONS[o.status] ?? [];
      if (!allowed.includes(to)) throw new Error('INVALID_TRANSITION');
      const timeline = [...(o.timeline ?? []), { status: to, at: new Date().toISOString(), by }];
      await em.update(
        OrderEntity,
        { id: orderId, tenantId },
        {
          status: to,
          timeline,
          trackingNo: extra.trackingNo ?? o.trackingNo,
          updatedAt: new Date()
        }
      );
      if (to === 'delivered') {
        await em.query(
          'UPDATE orders SET delivered_at = COALESCE(delivered_at, now()) WHERE id = $1 AND tenant_id = $2',
          [orderId, tenantId]
        );
      }
      if (to === 'cancelled') {
        await em.query(
          "UPDATE shipments SET status = 'undelivered', pickup_code = NULL, updated_at = now() WHERE tenant_id = $1 AND order_id = $2 AND status NOT IN ('delivered', 'picked_up')",
          [tenantId, orderId]
        );
      }
      o.status = to as OrderRecord['status'];
      o.timeline = timeline;
      if (extra.trackingNo) o.trackingNo = extra.trackingNo;
      return this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? []));
    });
  }

  async voidInvoice(tenantId: string, invoiceId: string, reason: string): Promise<InvoiceRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const trimmed = (invoiceId ?? '').trim();
      const where = UUID_RE.test(trimmed)
        ? { id: trimmed, tenantId }
        : { number: trimmed.toUpperCase(), tenantId };
      const i = await em.getRepository(InvoiceEntity).findOne({ where });
      if (!i) throw new Error('INVOICE_NOT_FOUND');
      if (i.type !== 'sale') throw new Error('CANNOT_VOID_CREDIT_NOTE');
      if (i.voided) throw new Error('ALREADY_VOIDED');
      await em.update(InvoiceEntity, { id: i.id, tenantId }, { voided: true, voidReason: reason });
      i.voided = true;
      i.voidReason = reason;
      return this.invoiceToRecord(i);
    });
  }

  async markPaymentsRefunded(tenantId: string, orderId: string, reason?: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        `UPDATE payments
            SET status = 'refunded',
                refunds = COALESCE(refunds, '[]'::jsonb) || $3::jsonb
          WHERE tenant_id = $1 AND order_id = $2`,
        [
          tenantId,
          orderId,
          JSON.stringify([{ reason: reason ?? 'invoice_voided', at: new Date().toISOString() }])
        ]
      );
      // Parity with the in-memory repository: fully refunded payments zero
      // the order's paid amount.
      await em.query('UPDATE orders SET paid_paisa = 0 WHERE tenant_id = $1 AND id = $2', [
        tenantId,
        orderId
      ]);
    });
  }

  async recordPayment(tenantId: string, orderId: string, payment: PaymentLineRecord): Promise<void> {
    if (payment.amountPaisa <= 0) return;
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const existing = await em.getRepository(PaymentEntity).findOne({
        where: { tenantId, orderId }
      });
      if (existing) return;
      const now = new Date();
      await em.save(
        em.create(PaymentEntity, {
          id: randomUUID(),
          tenantId,
          invoiceId: payment.invoiceId ?? null,
          orderId,
          method: payment.method,
          gatewayRef: payment.gatewayRef ?? null,
          amountPaisa: payment.amountPaisa,
          status: 'paid',
          capturedAt: now,
          refunds: [],
          idempotencyKey: randomUUID(),
          createdAt: now
        })
      );
    });
  }

  async restoreOrderItems(tenantId: string, orderId: string, items: { variantId: string; qty: number }[]): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      for (const item of items) {
        const itemRows: { id: string; qty: number }[] = await em.query(
          'SELECT id::text AS id, qty FROM order_items WHERE order_id = $1 AND tenant_id = $2 AND variant_id = $3 FOR UPDATE',
          [orderId, tenantId, item.variantId]
        );
        if (!itemRows || itemRows.length === 0) {
          throw new Error('LINE_NOT_FOUND');
        }
        // DB-008: single writer — the SQL function validates the bound for
        // BOTH the INSERT and the UPDATE branch and raises QTY_EXCEEDS
        // instead of silently doing nothing.
        try {
          const returned: { returned_qty: number }[] = await em.query(
            'SELECT apply_order_item_return($1, $2, $3) AS returned_qty',
            [itemRows[0].id, tenantId, item.qty]
          );
          if (!returned || returned.length === 0) {
            // Fail closed: the function either returns a row or raises.
            throw new Error('QTY_EXCEEDS');
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('QTY_EXCEEDS')) {
            throw new Error('QTY_EXCEEDS');
          }
          throw err;
        }
      }
    });
  }

  async markItemsRestored(tenantId: string, orderId: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // DB-008: lock the item rows before the full-restore overwrite so a
      // concurrent apply_order_item_return increment cannot be lost (the
      // ledger upsert below reads these rows without a lock).
      await em.query(
        'SELECT id FROM order_items WHERE order_id = $1 AND tenant_id = $2 FOR UPDATE',
        [orderId, tenantId]
      );
      await em.query(
        `INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty, updated_at)
         SELECT id, tenant_id, qty, now()
         FROM order_items
         WHERE order_id = $1 AND tenant_id = $2
         ON CONFLICT (order_item_id)
         DO UPDATE SET returned_qty = EXCLUDED.returned_qty, updated_at = now()`,
        [orderId, tenantId]
      );
      await em.query(
        `UPDATE order_items
         SET status = 'restored', returned_qty = qty
         WHERE order_id = $1 AND tenant_id = $2`,
        [orderId, tenantId]
      );
    });
  }

  async attachInvoiceToPayments(tenantId: string, orderId: string, invoiceId: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.update(PaymentEntity, { orderId, tenantId }, { invoiceId });
    });
  }

  async tryClaimCheckout(tenantId: string, key: string, requestHash?: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        "DELETE FROM checkout_idempotency WHERE tenant_id = $1 AND created_at < now() - interval '24 hours'",
        [tenantId]
      );
      const initPayload = requestHash ? JSON.stringify({ __request_hash: requestHash }) : null;
      const rows: { key: string }[] = await em.query(
        'INSERT INTO checkout_idempotency (tenant_id, key, response) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING RETURNING key',
        [tenantId, key, initPayload]
      );
      if (rows.length === 0 && requestHash) {
        const existing: { hash: string | null }[] = await em.query(
          "SELECT response->>'__request_hash' AS hash FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2",
          [tenantId, key]
        );
        if (existing[0]?.hash && existing[0].hash !== requestHash) {
          throw new Error('IDEMPOTENCY_KEY_REUSED');
        }
      }
      return rows.length > 0;
    });
  }

  async releaseCheckout(tenantId: string, key: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // Cycle-2 fix: a failed checkout releases its idempotency claim so the
      // same key can be retried instead of 409 CHECKOUT_IN_PROGRESS for 24h.
      await em.query('DELETE FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2', [
        tenantId,
        key
      ]);
    });
  }

  async getCheckoutReplay(tenantId: string, key: string, requestHash?: string): Promise<unknown | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { response: Record<string, unknown> | null; completed_at: Date | null }[] = await em.query(
        'SELECT response, completed_at FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2',
        [tenantId, key]
      );
      if (!rows[0]) return undefined;
      const stored = rows[0].response;
      const storedHash =
        stored && typeof stored === 'object' ? (stored.__request_hash as string | undefined) : undefined;
      if (storedHash && requestHash && storedHash !== requestHash) {
        throw new Error('IDEMPOTENCY_KEY_REUSED');
      }
      if (!rows[0].completed_at || !stored) return undefined;
      if (typeof stored === 'object' && '__request_hash' in stored) {
        const { __request_hash: _ignored, ...clean } = stored;
        return clean;
      }
      return stored;
    });
  }

  async getCheckoutStatus(
    tenantId: string,
    key: string
  ): Promise<{ status: 'completed' | 'in_progress' | 'not_found'; response?: unknown }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { response: Record<string, unknown> | null; completed_at: Date | null }[] = await em.query(
        'SELECT response, completed_at FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2',
        [tenantId, key]
      );
      if (!rows[0]) return { status: 'not_found' };
      if (!rows[0].completed_at || !rows[0].response) return { status: 'in_progress' };
      const stored = rows[0].response;
      if (typeof stored === 'object' && '__request_hash' in stored) {
        const { __request_hash: _ignored, ...clean } = stored;
        return { status: 'completed', response: clean };
      }
      return { status: 'completed', response: stored };
    });
  }

  async completeCheckout(
    tenantId: string,
    key: string,
    orderNumber: string,
    response: unknown,
    requestHash?: string
  ): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const payload =
        requestHash && response && typeof response === 'object'
          ? { ...(response as Record<string, unknown>), __request_hash: requestHash }
          : response;
      await em.query(
        'UPDATE checkout_idempotency SET order_number = $3, response = $4, completed_at = now() WHERE tenant_id = $1 AND key = $2',
        [tenantId, key, orderNumber, JSON.stringify(payload)]
      );
    });
  }

  async report(tenantId: string, from: Date, to: Date): Promise<{ orders: OrderRecord[]; creditNotes: CreditNoteRecord[] }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const orders = await em
        .getRepository(OrderEntity)
        .createQueryBuilder('o')
        .leftJoinAndSelect('o.items', 'i')
        .leftJoinAndSelect('o.payments', 'p')
        .where('o.tenantId = :tenantId', { tenantId })
        .andWhere('o.createdAt BETWEEN :from AND :to', { from, to })
        .orderBy('o.createdAt', 'ASC')
        .getMany();
      // F-063: Filter credit notes by date range in SQL and resolve original sale invoice numbers.
      const credits = await em
        .getRepository(InvoiceEntity)
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .andWhere("c.type = 'credit'")
        .andWhere('c.voided = false')
        .andWhere('c.createdAt BETWEEN :from AND :to', { from, to })
        .orderBy('c.createdAt', 'ASC')
        .getMany();
      const creditOrderIds = [...new Set(credits.map((c) => c.orderId).filter((id): id is string => Boolean(id)))];
      const saleInvoiceByOrder = new Map<string, string>();
      if (creditOrderIds.length > 0) {
        const saleInvs: { order_id: string; number: string }[] = await em.query(
          "SELECT order_id::text AS order_id, number FROM invoices WHERE tenant_id = $1 AND type = 'sale' AND order_id = ANY($2::uuid[])",
          [tenantId, creditOrderIds]
        );
        for (const row of saleInvs) {
          saleInvoiceByOrder.set(row.order_id, row.number);
        }
      }
      const creditNotes: CreditNoteRecord[] = credits.map((c) => {
        const methodTag = (c.taxBreakdown ?? [])[0]?.taxClass ?? '';
        const refundMethod: 'cash' | 'original' = methodTag === 'refund:original' ? 'original' : 'cash';
        return {
          id: c.id,
          tenantId: c.tenantId,
          orderId: c.orderId ?? undefined,
          number: c.number,
          invoiceNumber: (c.orderId ? saleInvoiceByOrder.get(c.orderId) : undefined) ?? c.number,
          amountPaisa: c.totalPaisa,
          refundMethod,
          createdAt: c.createdAt.toISOString()
        };
      });
      const returned = await this.returnedQtyMap(em, orders.flatMap((o) => o.items ?? []));
      return { orders: orders.map((o) => this.orderToRecord(o, returned)), creditNotes };
    });
  }

  async setCommission(tenantId: string, orderId: string, commissionPaisa: number): Promise<OrderRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.update(OrderEntity, { id: orderId, tenantId }, { commissionPaisa, updatedAt: new Date() });
      const o = await em.getRepository(OrderEntity).findOne({ where: { id: orderId, tenantId }, relations: { items: true, payments: true } });
      return o ? this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? [])) : undefined;
    });
  }

  async setPaidPaisa(tenantId: string, orderId: string, paidPaisa: number): Promise<OrderRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.update(OrderEntity, { id: orderId, tenantId }, { paidPaisa, updatedAt: new Date() });
      const o = await em.getRepository(OrderEntity).findOne({ where: { id: orderId, tenantId }, relations: { items: true, payments: true } });
      return o ? this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? [])) : undefined;
    });
  }

  async findOrderPublic(
    number: string,
    phone: string,
    slug?: string
  ): Promise<(OrderRecord & { deliveredAt?: string | null }) | undefined> {
    const rows = await this.dataSource.query('SELECT * FROM order_public_lookup($1, $2, $3)', [
      number,
      phone,
      slug ?? null
    ]);
    if (!rows || rows.length === 0) return undefined;
    const o = rows[0] as {
      id: string;
      tenant_id: string;
      number: string;
      status: string;
      timeline: { status: string; at: string; by: string }[];
      tracking_no: string | null;
      delivered_at?: Date | string | null;
    };
    return {
      id: o.id,
      tenantId: o.tenant_id,
      number: o.number,
      source: 'storefront',
      status: o.status as OrderRecord['status'],
      customerSnapshot: { phone },
      subtotalPaisa: 0,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 0,
      paidPaisa: 0,
      codFlag: false,
      payments: [],
      items: [],
      timeline: o.timeline ?? [],
      trackingNo: o.tracking_no ?? undefined,
      deliveredAt: o.delivered_at ? new Date(o.delivered_at).toISOString() : null,
      createdAt: new Date().toISOString()
    };
  }
}
