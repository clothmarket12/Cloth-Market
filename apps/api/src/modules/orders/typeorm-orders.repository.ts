import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { getPktDayRange } from '@clothmarket/shared';
import { withRead, withTx } from '../../database/tx-context';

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
  OrderSummaryRow,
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

  async setLoyaltyRedeemedPoints(tenantId: string, orderId: string, points: number): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE orders SET loyalty_redeemed_points = $1 WHERE id = $2::uuid AND tenant_id = $3',
        [Math.max(0, Math.floor(points)), orderId, tenantId]
      );
    });
  }

  // SYS2-backend-api-006: exact points awarded at sale (see migration 080).
  async setLoyaltyEarnedPoints(tenantId: string, orderId: string, points: number): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE orders SET loyalty_earned_points = $1 WHERE id = $2::uuid AND tenant_id = $3',
        [Math.max(0, Math.floor(points)), orderId, tenantId]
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
      loyaltyRedeemedPoints: o.loyaltyRedeemedPoints ?? null,
      loyaltyEarnedPoints: o.loyaltyEarnedPoints ?? null,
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
      subtotalPaisa: i.subtotalPaisa ?? undefined,
      discountPaisa: i.discountPaisa ?? undefined,
      shippingPaisa: i.shippingPaisa ?? undefined,
      voided: i.voided,
      voidReason: i.voidReason ?? undefined,
      createdAt: i.createdAt.toISOString()
    };
  }

  async nextNumber(tenantId: string, prefix: string): Promise<string> {
    const kind = prefix === 'ORD' ? 'order' : prefix === 'INV' ? 'invoice' : 'credit_note';
    return withTx(this.dataSource, async (em) => {
      // SYS-DB-006: next_tenant_seq INSERTs into the FORCE-RLS tenant_sequences
      // table, which fails closed (42501) unless app.tenant_id is set. Set the
      // GUC transaction-locally here so the method is self-contained for a
      // fresh transaction as well as an ambient one (previously every caller
      // relied on an earlier scope() in the same transaction).
      await this.scope(em, tenantId);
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
      // PERF-004: single multi-row INSERT per relation instead of one
      // query per line/payment inside the transaction.
      if (order.items.length > 0) {
        await em.insert(
          OrderItemEntity,
          order.items.map((item) => ({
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
          }))
        );
      }
      if (order.payments.length > 0) {
        await em.insert(
          PaymentEntity,
          order.payments.map((p) => ({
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
          }))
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
        subtotalPaisa: invoice.subtotalPaisa ?? null,
        discountPaisa: invoice.discountPaisa ?? null,
        shippingPaisa: invoice.shippingPaisa ?? null,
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
    return withRead(this.dataSource, tenantId, async (em) => {
      const rawSize = Number(filters.pageSize);
      const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
      const rawPage = Number(filters.page);
      const page = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);

      const searchClause =
        "(o.number ILIKE :q OR o.customer_snapshot->>'phone' ILIKE :q OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.sku_snapshot ILIKE :q))";

      // SYS-UX-004: the dashboard sends bare YYYY-MM-DD by contract; expand it
      // to Asia/Karachi day boundaries (UTC+5) exactly like ReportsService.window
      // so an Orders "today" filter reconciles with the PKT Today KPIs instead
      // of the previous (UTC-midnight) 05:00-PKT-off window.
      const fromDate = filters.from ? getPktDayRange(filters.from, filters.from).fromDate : undefined;
      const toDate = filters.to ? getPktDayRange(filters.to, filters.to).toDate : undefined;

      const countQb = em.getRepository(OrderEntity).createQueryBuilder('o').where('o.tenantId = :tenantId', { tenantId });
      if (filters.status) countQb.andWhere('o.status = :status', { status: filters.status });
      if (filters.q) {
        countQb.andWhere(searchClause, { q: '%' + filters.q + '%' });
      }
      // SYS-UX-004: PKT-anchored inclusive calendar-day boundaries.
      if (fromDate) countQb.andWhere('o.createdAt >= :fromDate', { fromDate });
      if (toDate) countQb.andWhere('o.createdAt <= :toDate', { toDate });
      const total = await countQb.getCount();

      // F-49: Use EXISTS subquery for SKU filter instead of filtering the joined alias `i`,
      // so all order_items of matching orders are returned intact.
      const qb = em
        .getRepository(OrderEntity)
        .createQueryBuilder('o')
        .leftJoinAndSelect('o.items', 'i')
        .leftJoinAndSelect('o.payments', 'p')
        .where('o.tenantId = :tenantId', { tenantId })
        // SYS5-API-005: keyset-stable total order (createdAt, id) so pagination
        // is total and stable even when several orders share a timestamp.
        .orderBy('o.createdAt', 'DESC')
        .addOrderBy('o.id', 'DESC')
        .skip((page - 1) * size)
        .take(size);
      if (filters.status) qb.andWhere('o.status = :status', { status: filters.status });
      if (filters.q) {
        qb.andWhere(searchClause, { q: '%' + filters.q + '%' });
      }
      if (fromDate) qb.andWhere('o.createdAt >= :fromDate', { fromDate });
      if (toDate) qb.andWhere('o.createdAt <= :toDate', { toDate });
      const rows = await qb.getMany();
      const returned = await this.returnedQtyMap(em, rows.flatMap((o) => o.items ?? []));
      return { data: rows.map((o) => this.orderToRecord(o, returned)), total };
    });
  }

  async findOrder(tenantId: string, orderId: string): Promise<OrderRecord | undefined> {
    return withRead(this.dataSource, tenantId, async (em) => {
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
    // PERF-004: read-only invoice lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const trimmed = (invoiceId ?? '').trim();
      const where = UUID_RE.test(trimmed)
        ? { id: trimmed, tenantId }
        : { number: trimmed.toUpperCase(), tenantId };
      const i = await em.getRepository(InvoiceEntity).findOne({ where });
      return i ? this.invoiceToRecord(i) : undefined;
    });
  }

  async findInvoiceByOrder(tenantId: string, orderId: string): Promise<InvoiceRecord | undefined> {
    // PERF-004: read-only invoice lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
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
      // SYS-DB-002: the void flag check MUST live in the UPDATE predicate (or
      // a row lock), not only in the read above. Two concurrent voids both
      // read voided=false; without this guard the second blocks on the row
      // lock, then re-sets voided=true and returns success (duplicate
      // invoice.voided webhook/audit). The UPDATE takes the row lock and
      // matches zero rows once the winner committed.
      const raw: unknown = await em.query(
        `UPDATE invoices
            SET voided = true, void_reason = $3
          WHERE id = $1::uuid AND tenant_id = $2::uuid AND voided = false
          RETURNING id`,
        [i.id, tenantId, reason]
      );
      const updated = Array.isArray((raw as unknown[])?.[0]) ? ((raw as unknown[])[0] as unknown[]) : (raw as unknown[]);
      if (!Array.isArray(updated) || updated.length === 0) throw new Error('ALREADY_VOIDED');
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
      // SYS3-API-004: idempotency as compare-and-noop, not silent drop. A byte
      // identical re-record is a harmless retry; a second payment with a
      // different method/amount is a money-path defect that must surface, not
      // be swallowed (the at-most-one-payment invariant stays enforced here).
      if (existing) {
        if (existing.method === payment.method && existing.amountPaisa === payment.amountPaisa) return;
        throw new Error('PAYMENT_ALREADY_RECORDED');
      }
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
    if (items.length === 0) return;
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // SYS2-PERF-002: batch the return-ledger writes. The old loop issued a
      // SELECT ... FOR UPDATE + apply_order_item_return() per line (2N
      // round trips) while the sibling stock restore in the same flow was a
      // single unnest write. Lock every candidate line in one statement, then
      // apply all increments in one INSERT ... ON CONFLICT DO UPDATE. The
      // order_item_returns trigger (migration 038) still enforces the
      // returned_qty <= sold bound for every row and raises QTY_EXCEEDS, so
      // the DB-008 fail-closed backstop is unchanged.
      const rows: { id: string; variant_id: string }[] = await em.query(
        `SELECT id::text AS id, variant_id::text AS variant_id
           FROM order_items
          WHERE order_id = $1 AND tenant_id = $2 AND variant_id = ANY($3::uuid[])
          ORDER BY variant_id, created_at ASC, id ASC
          FOR UPDATE`,
        [orderId, tenantId, items.map((i) => i.variantId)]
      );
      const lineByVariant = new Map<string, string>();
      for (const r of rows) if (!lineByVariant.has(r.variant_id)) lineByVariant.set(r.variant_id, r.id);
      // Aggregate by line: repeated variants in one request accumulate exactly
      // like the old sequential apply calls, and one line can never appear
      // twice in the same ON CONFLICT statement.
      const qtyByLine = new Map<string, number>();
      for (const item of items) {
        const lineId = lineByVariant.get(item.variantId);
        if (!lineId) throw new Error('LINE_NOT_FOUND');
        qtyByLine.set(lineId, (qtyByLine.get(lineId) ?? 0) + item.qty);
      }
      const lineIds = [...qtyByLine.keys()];
      const qtys = [...qtyByLine.values()];
      try {
        const applied: { returned_qty: number }[] = await em.query(
          `WITH input AS (
             SELECT * FROM unnest($2::uuid[], $3::int[]) AS d(item_id, qty)
           ),
           applied AS (
             INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty, updated_at)
             SELECT item_id, $1, qty, now() FROM input
             ON CONFLICT (order_item_id)
             DO UPDATE SET returned_qty = order_item_returns.returned_qty + EXCLUDED.returned_qty,
                           updated_at = now()
             RETURNING order_item_id, returned_qty
           )
           SELECT returned_qty FROM applied`,
          [tenantId, lineIds, qtys]
        );
        if (!applied || applied.length !== lineIds.length) {
          // Fail closed: every requested line must produce a ledger row.
          throw new Error('QTY_EXCEEDS');
        }
        // Mirror the ledger value onto order_items in one statement (the
        // apply_order_item_return function used to do this per row).
        await em.query(
          `UPDATE order_items i
              SET returned_qty = r.returned_qty
             FROM order_item_returns r
            WHERE r.order_item_id = i.id
              AND i.order_id = $1 AND i.tenant_id = $2
              AND i.id = ANY($3::uuid[])`,
          [orderId, tenantId, lineIds]
        );
      } catch (err) {
        if (err instanceof Error && err.message.includes('QTY_EXCEEDS')) {
          throw new Error('QTY_EXCEEDS');
        }
        throw err;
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
      // AUD-C4-015: completion-aware retention. Stale INCOMPLETE claims are
      // pruned at 24h (a claim that never completed can only block retries),
      // while COMPLETED claims — the replay source shared by checkout AND the
      // adjust/return/void namespaces — are retained for 30 days so a late
      // retry replays instead of re-applying the mutation.
      await em.query(
        `DELETE FROM checkout_idempotency
          WHERE tenant_id = $1
            AND (
              (completed_at IS NULL AND created_at < now() - interval '24 hours')
              OR (completed_at IS NOT NULL AND created_at < now() - interval '30 days')
            )`,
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
      // AUD-C2-006: never delete a COMPLETED claim (mirrors the in-memory
      // repository's `!entry.completedAt` guard). An ambiguous COMMIT that
      // actually committed must stay replay-safe when the client retries.
      await em.query(
        'DELETE FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2 AND completed_at IS NULL',
        [tenantId, key]
      );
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

  // F-063: credit notes for a window with the original sale invoice number
  // resolved. Shared by report() (rich rows) and reportSummary() (scalars) so
  // the two projections cannot drift.
  private async loadCreditNotes(
    em: EntityManager,
    tenantId: string,
    from: Date,
    to: Date
  ): Promise<CreditNoteRecord[]> {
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
    return credits.map((c) => {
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
      const creditNotes = await this.loadCreditNotes(em, tenantId, from, to);
      const returned = await this.returnedQtyMap(em, orders.flatMap((o) => o.items ?? []));
      return { orders: orders.map((o) => this.orderToRecord(o, returned)), creditNotes };
    });
  }

  // PERF-003: slim scalar projection for the sales/statements JSON paths. No
  // items/payments entity hydration — the response needs six scalars per order
  // and the first payment method, both resolved in SQL. Runs on withRead
  // (autocommit) since it never writes.
  async reportSummary(
    tenantId: string,
    from: Date,
    to: Date
  ): Promise<{ orders: OrderSummaryRow[]; creditNotes: CreditNoteRecord[] }> {
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: {
        id: string;
        number: string;
        source: string;
        status: string;
        total_paisa: string;
        paid_paisa: string;
        commission_paisa: string | null;
        cod_flag: boolean;
        payment_method: string | null;
        created_at: Date;
      }[] = await em.query(
        `SELECT o.id::text AS id, o.number, o.source::text AS source, o.status::text AS status,
                o.total_paisa::text AS total_paisa, o.paid_paisa::text AS paid_paisa,
                o.commission_paisa::text AS commission_paisa, o.cod_flag,
                (SELECT p.method::text FROM payments p
                  WHERE p.order_id = o.id AND p.tenant_id = o.tenant_id
                  ORDER BY p.created_at ASC LIMIT 1) AS payment_method,
                o.created_at
           FROM orders o
          WHERE o.tenant_id = $1 AND o.created_at BETWEEN $2 AND $3
          ORDER BY o.created_at ASC`,
        [tenantId, from, to]
      );
      const creditNotes = await this.loadCreditNotes(em, tenantId, from, to);
      return {
        orders: rows.map((r) => ({
          id: r.id,
          number: r.number,
          source: r.source as OrderSummaryRow['source'],
          status: r.status as OrderSummaryRow['status'],
          totalPaisa: Number(r.total_paisa),
          paidPaisa: Number(r.paid_paisa),
          commissionPaisa: r.commission_paisa == null ? 0 : Number(r.commission_paisa),
          codFlag: r.cod_flag,
          paymentMethod: r.payment_method ?? undefined,
          createdAt: new Date(r.created_at).toISOString()
        })),
        creditNotes
      };
    });
  }

  // -------------------------------------------------------------------------
  // PERF-003: SQL-side aggregates (KPI/trend/Z-report/COD). All statements
  // run inside withTx + scope() with explicit tenant_id predicates, exactly
  // like the codReport shipments query. PKT bucketing: toPktDateKey is UTC+5
  // fixed (shared/format.ts), so the TZ-independent
  // ((created_at AT TIME ZONE 'UTC') + interval '5 hours')::date::text is
  // byte-identical regardless of the session TimeZone.
  // -------------------------------------------------------------------------

  async salesAggregates(tenantId: string, from: Date, to: Date) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const [o] = await em.query(
        `SELECT COALESCE(SUM(total_paisa) FILTER (WHERE status <> 'cancelled'), 0)::bigint AS sales_paisa,
                COUNT(*) FILTER (WHERE status <> 'cancelled')::bigint AS orders
           FROM orders WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
        [tenantId, from, to]
      );
      const mix: { method: string; amount_paisa: string | number }[] = await em.query(
        `SELECT p.method::text AS method, COALESCE(SUM(p.amount_paisa), 0)::bigint AS amount_paisa
           FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.tenant_id = $1 AND o.tenant_id = $1 AND o.status <> 'cancelled'
            AND o.created_at BETWEEN $2 AND $3
          GROUP BY 1 ORDER BY 1`,
        [tenantId, from, to]
      );
      // rpt-02 (6.42): 'refund:original' nets against the source order's
      // first payment method WITHOUT the order-side window/status gate — a
      // refund issued in this window for an order created earlier must still
      // attribute to that order's actual method (gateway/pos/...), not fall
      // back to 'cash' (which would silently shift the payment-mix and COD
      // reconciliation numbers). 'cash' remains only the genuine fallback
      // when the order has no payment row at all. First-payment resolution
      // via ORDER BY created_at, id assumes the at-most-one-payment-row-per-
      // order invariant (recordPayment enforces it in both repos).
      const refunds: { method: string; amount_paisa: string | number }[] = await em.query(
        `SELECT CASE WHEN c.tax_breakdown->0->>'taxClass' = 'refund:original'
                      THEN COALESCE((SELECT p2.method::text FROM payments p2
                                     WHERE p2.order_id = c.order_id AND p2.tenant_id = c.tenant_id
                                     ORDER BY p2.created_at, p2.id LIMIT 1), 'cash')
                      ELSE 'cash' END AS method,
                COALESCE(SUM(c.total_paisa), 0)::bigint AS amount_paisa
           FROM invoices c
          WHERE c.tenant_id = $1 AND c.type = 'credit' AND c.voided = false
            AND c.created_at BETWEEN $2 AND $3
          GROUP BY 1 ORDER BY 1`,
        [tenantId, from, to]
      );
      return {
        salesPaisa: Number(o.sales_paisa),
        orders: Number(o.orders),
        paymentMix: mix.map((r) => ({ method: r.method, amountPaisa: Number(r.amount_paisa) })),
        refundsPaisa: refunds.reduce((s, r) => s + Number(r.amount_paisa), 0),
        refundsByMethod: refunds.map((r) => ({ method: r.method, amountPaisa: Number(r.amount_paisa) }))
      };
    });
  }

  async salesTrend(tenantId: string, from: Date, to: Date) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // UNION ALL keeps refund-only days in the result so the service's
      // zero-filled buckets net them exactly like the old JS loop (a refund
      // on a day with no orders still nets that day's bucket).
      const rows: { day: string; sales_paisa: string | number; orders: string | number; refunds_paisa: string | number }[] =
        await em.query(
          `SELECT day, SUM(sales_paisa)::bigint AS sales_paisa, SUM(orders)::bigint AS orders,
                  SUM(refunds_paisa)::bigint AS refunds_paisa
             FROM (
               SELECT ((o.created_at AT TIME ZONE 'UTC') + interval '5 hours')::date::text AS day,
                      COALESCE(SUM(o.total_paisa) FILTER (WHERE o.status <> 'cancelled'), 0)::bigint AS sales_paisa,
                      COUNT(*) FILTER (WHERE o.status <> 'cancelled')::bigint AS orders,
                      0::bigint AS refunds_paisa
                 FROM orders o
                WHERE o.tenant_id = $1 AND o.created_at BETWEEN $2 AND $3
                GROUP BY 1
               UNION ALL
               SELECT ((c.created_at AT TIME ZONE 'UTC') + interval '5 hours')::date::text AS day,
                      0::bigint, 0::bigint,
                      COALESCE(SUM(c.total_paisa), 0)::bigint AS refunds_paisa
                 FROM invoices c
                WHERE c.tenant_id = $1 AND c.type = 'credit' AND c.voided = false
                  AND c.created_at BETWEEN $2 AND $3
                GROUP BY 1
             ) t
            GROUP BY 1 ORDER BY 1`,
          [tenantId, from, to]
        );
      return rows.map((r) => ({
        date: r.day,
        salesPaisa: Number(r.sales_paisa),
        orders: Number(r.orders),
        refundsPaisa: Number(r.refunds_paisa)
      }));
    });
  }

  async countSalesOrders(tenantId: string, from: Date, to: Date): Promise<number> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { count: string | number }[] = await em.query(
        `SELECT COUNT(*)::bigint AS count FROM orders
          WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3 AND status <> 'cancelled'`,
        [tenantId, from, to]
      );
      return Number(rows[0]?.count ?? 0);
    });
  }

  async posAggregates(tenantId: string, from: Date, to: Date, staffId?: string) {
    // Parity with the old JS staff filter: a falsy staffId means no filter;
    // a non-uuid staffId can never equal a uuid created_by, so it matches
    // nothing (the ::text comparisons preserve that without a cast error).
    const staffFilter = staffId ? staffId : null;
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows = await em.query(
        `WITH sales AS (SELECT o.id FROM orders o
                         WHERE o.tenant_id = $1 AND o.source = 'pos' AND o.status <> 'cancelled'
                           AND o.created_at BETWEEN $2 AND $3
                           AND ($4::text IS NULL OR o.created_by::text = $4::text)),
             scoped_credits AS (SELECT c.id, c.total_paisa, c.order_id, c.tax_breakdown FROM invoices c
                         WHERE c.tenant_id = $1 AND c.type = 'credit' AND c.voided = false
                           AND c.created_at BETWEEN $2 AND $3
                           AND (($4::text IS NULL AND c.order_id IS NULL) OR c.order_id IN (SELECT id FROM sales)))
        SELECT (SELECT COALESCE(SUM(total_paisa), 0)::bigint FROM orders
                 WHERE tenant_id = $1 AND source = 'pos' AND status <> 'cancelled'
                   AND created_at BETWEEN $2 AND $3
                   AND ($4::text IS NULL OR created_by::text = $4::text)) AS sales_paisa,
               (SELECT COUNT(*)::bigint FROM sales) AS orders,
               (SELECT COUNT(*)::bigint FROM scoped_credits) AS refunds_count,
               (SELECT COALESCE(SUM(total_paisa), 0)::bigint FROM scoped_credits) AS refunds_paisa,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('method', method, 'amount_paisa', amount_paisa) ORDER BY method) FROM (
                  SELECT p.method::text AS method, COALESCE(SUM(p.amount_paisa), 0)::bigint AS amount_paisa
                    FROM payments p JOIN orders o ON o.id = p.order_id
                   WHERE p.tenant_id = $1 AND o.tenant_id = $1 AND o.source = 'pos' AND o.status <> 'cancelled'
                     AND o.created_at BETWEEN $2 AND $3 AND ($4::text IS NULL OR o.created_by::text = $4::text)
                   GROUP BY 1) m), '[]'::jsonb) AS mix,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('method', method, 'amount_paisa', amount_paisa) ORDER BY method) FROM (
                  SELECT CASE WHEN c.tax_breakdown->0->>'taxClass' = 'refund:original' AND c.order_id IN (SELECT id FROM sales)
                              THEN COALESCE((SELECT p2.method::text FROM payments p2
                                              WHERE p2.order_id = c.order_id AND p2.tenant_id = c.tenant_id
                                              ORDER BY p2.created_at, p2.id LIMIT 1), 'cash')
                              ELSE 'cash' END AS method,
                         COALESCE(SUM(c.total_paisa), 0)::bigint AS amount_paisa
                    FROM invoices c WHERE c.id IN (SELECT id FROM scoped_credits) GROUP BY 1) r), '[]'::jsonb) AS refunds_by_method`,
        [tenantId, from, to, staffFilter]
      );
      const o = rows[0] as {
        sales_paisa: string | number;
        orders: string | number;
        refunds_count: string | number;
        refunds_paisa: string | number;
        mix: { method: string; amount_paisa: string | number }[] | null;
        refunds_by_method: { method: string; amount_paisa: string | number }[] | null;
      };
      return {
        salesPaisa: Number(o.sales_paisa),
        orders: Number(o.orders),
        paymentMix: (o.mix ?? []).map((r) => ({ method: r.method, amountPaisa: Number(r.amount_paisa) })),
        refundsCount: Number(o.refunds_count),
        refundsPaisa: Number(o.refunds_paisa),
        refundsByMethod: (o.refunds_by_method ?? []).map((r) => ({
          method: r.method,
          amountPaisa: Number(r.amount_paisa)
        }))
      };
    });
  }

  async codRows(tenantId: string, from: Date, to: Date) {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // collected = the shipment's cod_amount_paisa when a shipment row
      // exists (the fulfillment flow keeps at most one per order, so SUM over
      // the order's rows is exact), else the JS fallback min(max(paid,0),total).
      // HAVING COUNT(*) > 0 makes the scalar subquery NULL when no shipment
      // exists, preserving the fallback for legacy rows exactly.
      const collectedExpr = `COALESCE((SELECT COALESCE(SUM(s.cod_amount_paisa), 0)
             FROM shipments s
            WHERE s.order_id = o.id AND s.tenant_id = o.tenant_id
           HAVING COUNT(*) > 0),
          LEAST(GREATEST(o.paid_paisa, 0), o.total_paisa))`;
      const rowResults: {
        number: string;
        source: string;
        created_at: Date | string;
        total_paisa: number;
        paid_paisa: number;
        collected_paisa: string | number;
      }[] = await em.query(
        `SELECT o.number, o.source, o.created_at, o.total_paisa, o.paid_paisa,
                ${collectedExpr} AS collected_paisa
           FROM orders o
          WHERE o.tenant_id = $1 AND o.cod_flag AND o.status = 'delivered'
            AND o.created_at BETWEEN $2 AND $3
          ORDER BY o.created_at ASC`,
        [tenantId, from, to]
      );
      const totals = await em.query(
        `SELECT COUNT(*)::bigint AS orders,
                COALESCE(SUM(o.total_paisa), 0)::bigint AS total_paisa,
                COALESCE(SUM(${collectedExpr}), 0)::bigint AS collected_paisa,
                COALESCE(SUM(GREATEST(0, ${collectedExpr} - GREATEST(o.paid_paisa, 0))), 0)::bigint AS refunds_paisa,
                COALESCE(SUM(GREATEST(0, o.total_paisa - ${collectedExpr})), 0)::bigint AS outstanding_paisa
           FROM orders o
          WHERE o.tenant_id = $1 AND o.cod_flag AND o.status = 'delivered'
            AND o.created_at BETWEEN $2 AND $3`,
        [tenantId, from, to]
      );
      const t = totals[0] as {
        orders: string | number;
        total_paisa: string | number;
        collected_paisa: string | number;
        refunds_paisa: string | number;
        outstanding_paisa: string | number;
      };
      return {
        rows: rowResults.map((r) => ({
          number: r.number,
          source: r.source,
          createdAt: new Date(r.created_at).toISOString(),
          totalPaisa: Number(r.total_paisa),
          paidPaisa: Number(r.paid_paisa),
          collectedPaisa: Number(r.collected_paisa)
        })),
        totals: {
          orders: Number(t.orders),
          totalPaisa: Number(t.total_paisa),
          collectedPaisa: Number(t.collected_paisa),
          refundsPaisa: Number(t.refunds_paisa),
          outstandingPaisa: Number(t.outstanding_paisa)
        }
      };
    });
  }

  // PERF-003/PERF-020: keyset-paged streams for the CSV exporters. One page
  // of 1000 rows per transaction (withTx + scope); memory stays bounded and
  // Readable.from applies backpressure. Ordering (createdAt, id) may reorder
  // equal-createdAt rows vs the old full-list sort — harmless for CSV.
  async *streamSalesRows(
    tenantId: string,
    from: Date,
    to: Date
  ): AsyncIterable<{ number: string; source: string; status: string; totalPaisa: number; paidPaisa: number; createdAt: string }> {
    let afterCreated: Date | undefined;
    let afterId: string | undefined;
    for (;;) {
      const rows = await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        let qb = em
          .getRepository(OrderEntity)
          .createQueryBuilder('o')
          .select(['o.id', 'o.number', 'o.source', 'o.status', 'o.totalPaisa', 'o.paidPaisa', 'o.createdAt'])
          .where('o.tenantId = :tenantId', { tenantId })
          .andWhere('o.createdAt BETWEEN :from AND :to', { from, to })
          .andWhere("o.status <> 'cancelled'")
          .orderBy('o.createdAt', 'ASC')
          .addOrderBy('o.id', 'ASC')
          .take(1000);
        if (afterCreated && afterId) {
          qb = qb.andWhere(
            '(o.createdAt > :afterCreated OR (o.createdAt = :afterCreated AND o.id > :afterId))',
            { afterCreated, afterId }
          );
        }
        return qb.getMany();
      });
      if (rows.length === 0) return;
      for (const o of rows) {
        yield {
          number: o.number,
          source: o.source,
          status: o.status,
          totalPaisa: o.totalPaisa,
          paidPaisa: o.paidPaisa,
          createdAt: o.createdAt.toISOString()
        };
      }
      const last = rows[rows.length - 1];
      afterCreated = last.createdAt;
      afterId = last.id;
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
    // One grouped refund map up front (credit notes in the window).
    const refundsByOrder = await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { order_id: string; refunds_paisa: string | number }[] = await em.query(
        `SELECT order_id::text AS order_id, COALESCE(SUM(total_paisa), 0)::bigint AS refunds_paisa
           FROM invoices
          WHERE tenant_id = $1 AND type = 'credit' AND voided = false
            AND created_at BETWEEN $2 AND $3 AND order_id IS NOT NULL
          GROUP BY 1`,
        [tenantId, from, to]
      );
      return new Map(rows.map((r) => [r.order_id, Number(r.refunds_paisa)]));
    });
    let afterCreated: Date | undefined;
    let afterId: string | undefined;
    for (;;) {
      const rows = await withTx(this.dataSource, async (em) => {
        await this.scope(em, tenantId);
        let qb = em
          .getRepository(OrderEntity)
          .createQueryBuilder('o')
          .select(['o.id', 'o.number', 'o.createdAt', 'o.codFlag', 'o.totalPaisa', 'o.commissionPaisa'])
          .leftJoinAndSelect('o.payments', 'p')
          .where('o.tenantId = :tenantId', { tenantId })
          .andWhere('o.createdAt BETWEEN :from AND :to', { from, to })
          .andWhere("o.status <> 'cancelled'")
          .orderBy('o.createdAt', 'ASC')
          .addOrderBy('o.id', 'ASC')
          .take(1000);
        if (afterCreated && afterId) {
          qb = qb.andWhere(
            '(o.createdAt > :afterCreated OR (o.createdAt = :afterCreated AND o.id > :afterId))',
            { afterCreated, afterId }
          );
        }
        return qb.getMany();
      });
      if (rows.length === 0) return;
      for (const o of rows) {
        yield {
          number: o.number,
          source: o.source,
          createdAt: o.createdAt.toISOString(),
          method: o.payments?.[0]?.method ?? (o.codFlag ? 'cod' : ''),
          codFlag: o.codFlag,
          grossPaisa: o.totalPaisa,
          refundsPaisa: refundsByOrder.get(o.id) ?? 0,
          commissionPaisa: o.commissionPaisa ?? 0
        };
      }
      const last = rows[rows.length - 1];
      afterCreated = last.createdAt;
      afterId = last.id;
    }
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

  // SYS3-FIN-001: reduce commission_paisa in place, proportionally to the
  // refunded share of the collected amount, and record the negative adjustment
  // in commission_reversals (migration 083) so the immutable monthly statement
  // locks the post-refund figure and the reduction stays auditable.
  async reverseCommission(tenantId: string, orderId: string, refundPaisa: number, collectedPaisa?: number): Promise<number> {
    if (!Number.isFinite(refundPaisa) || refundPaisa <= 0) return 0;
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { commission_paisa: string | number | null; paid_paisa: string | number | null; total_paisa: string | number | null }[] =
        await em.query(
          `SELECT commission_paisa, paid_paisa, total_paisa
             FROM orders
            WHERE id = $1::uuid AND tenant_id = $2::uuid
            FOR UPDATE`,
          [orderId, tenantId]
        );
      const o = rows[0];
      if (!o) return 0;
      const commission = Number(o.commission_paisa ?? 0);
      if (!Number.isFinite(commission) || commission <= 0) return 0;
      const paid = Number(o.paid_paisa ?? 0);
      const total = Number(o.total_paisa ?? 0);
      // SYS3-FIN-001: prefer the caller's pre-refund snapshot; fall back to
      // the current row only for legacy callers that predate the parameter.
      const basis =
        typeof collectedPaisa === 'number' && Number.isFinite(collectedPaisa) && collectedPaisa > 0
          ? collectedPaisa
          : paid > 0
            ? paid
            : Math.max(total, 1);
      const reversal = Math.min(
        commission,
        Math.max(0, Math.round((commission * refundPaisa) / basis))
      );
      if (reversal <= 0) return 0;
      await em.query(
        `UPDATE orders
            SET commission_paisa = GREATEST(0, commission_paisa - $3), updated_at = now()
          WHERE id = $1::uuid AND tenant_id = $2::uuid`,
        [orderId, tenantId, reversal]
      );
      await em.query(
        `INSERT INTO commission_reversals (tenant_id, order_id, amount_paisa, reason, created_at)
         VALUES ($1, $2::uuid, $3, $4, now())`,
        [tenantId, orderId, reversal, 'refund']
      );
      return reversal;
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
