import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { withTx } from '../../database/tx-context';

// Dev identities ('owner-1') are not UUIDs; the users table will provide
// real UUIDs — normalize non-UUID actor references to NULL at the DB boundary.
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

// TypeORM-backed order book. Same transaction-local tenant scoping as the
// catalog repository (Architecture.md section 5).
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
        returnedQty: returned?.get(i.id) ?? 0
      })),
      timeline: o.timeline ?? [],
      trackingNo: o.trackingNo ?? undefined,
      commissionPaisa: o.commissionPaisa ?? undefined,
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

  // BR-09: per-tenant gapless sequence from next_tenant_seq (migration 001).
  async nextNumber(tenantId: string, prefix: string): Promise<string> {
    const kind = prefix === 'ORD' ? 'order' : prefix === 'INV' ? 'invoice' : 'credit_note';
    return withTx(this.dataSource, async (em) => {
      const rows: { seq: string }[] = await em.query('SELECT next_tenant_seq($1, $2) AS seq', [tenantId, kind]);
      const seq = Number(rows[0].seq);
      const year = new Date().getFullYear();
      return prefix + '-' + year + '-' + String(seq).padStart(6, '0');
    });
  }

  async addOrder(order: OrderRecord): Promise<OrderRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, order.tenantId);
      const now = new Date();
      const entity = em.create(OrderEntity, {
        id: order.id,
        tenantId: order.tenantId,
        number: order.number,
        source: order.source,
        status: order.status,
        customerId: null,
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
      type: 'credit',
      number: note.number,
      totalPaisa: note.amountPaisa,
      taxBreakdown: [],
      voided: false,
      createdAt: note.createdAt
    });
    return {
      id: invoice.id,
      tenantId: invoice.tenantId,
      number: invoice.number,
      invoiceNumber: note.invoiceNumber,
      amountPaisa: invoice.totalPaisa,
      refundMethod: note.refundMethod,
      createdAt: invoice.createdAt
    };
  }

  async listOrders(
    tenantId: string,
    filters: { status?: string; q?: string; page?: number; pageSize?: number }
  ): Promise<{ data: OrderRecord[]; total: number }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const size = Math.min(filters.pageSize || 20, 100);
      const page = Math.max(filters.page || 1, 1);

      const countQb = em.getRepository(OrderEntity).createQueryBuilder('o').where('o.tenantId = :tenantId', { tenantId });
      if (filters.status) countQb.andWhere('o.status = :status', { status: filters.status });
      if (filters.q) {
        countQb.andWhere(
          "(o.number ILIKE :q OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.sku_snapshot ILIKE :q))",
          { q: '%' + filters.q + '%' }
        );
      }
      const total = await countQb.getCount();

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
        qb.andWhere('(o.number ILIKE :q OR i.skuSnapshot ILIKE :q)', { q: '%' + filters.q + '%' });
      }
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

  async findInvoice(tenantId: string, invoiceId: string): Promise<InvoiceRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const i = await em.getRepository(InvoiceEntity).findOne({ where: { id: invoiceId, tenantId } });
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

  async transition(
    tenantId: string,
    orderId: string,
    to: string,
    by: string,
    extra: { trackingNo?: string; reason?: string }
  ): Promise<OrderRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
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
      o.status = to as OrderRecord['status'];
      o.timeline = timeline;
      if (extra.trackingNo) o.trackingNo = extra.trackingNo;
      return this.orderToRecord(o, await this.returnedQtyMap(em, o.items ?? []));
    });
  }

  async voidInvoice(tenantId: string, invoiceId: string, reason: string): Promise<InvoiceRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const i = await em.getRepository(InvoiceEntity).findOne({ where: { id: invoiceId, tenantId } });
      if (!i) throw new Error('INVOICE_NOT_FOUND');
      if (i.voided) throw new Error('ALREADY_VOIDED');
      await em.update(InvoiceEntity, { id: invoiceId, tenantId }, { voided: true, voidReason: reason });
      i.voided = true;
      i.voidReason = reason;
      return this.invoiceToRecord(i);
    });
  }

  async restoreOrderItems(tenantId: string, orderId: string, items: { variantId: string; qty: number }[]): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      for (const item of items) {
        const itemRows: { id: string }[] = await em.query(
          'SELECT id::text AS id FROM order_items WHERE order_id = $1 AND tenant_id = $2 AND variant_id = $3',
          [orderId, tenantId, item.variantId]
        );
        if (!itemRows || itemRows.length === 0) {
          throw new Error('LINE_NOT_FOUND');
        }
        await em.query(
          `INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (order_item_id)
           DO UPDATE SET returned_qty = order_item_returns.returned_qty + EXCLUDED.returned_qty,
                         updated_at = now()`,
          [itemRows[0].id, tenantId, item.qty]
        );
      }
    });
  }

  async markItemsRestored(tenantId: string, orderId: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.update(OrderItemEntity, { orderId, tenantId }, { status: 'restored' });
    });
  }

  async attachInvoiceToPayments(tenantId: string, orderId: string, invoiceId: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.update(PaymentEntity, { orderId, tenantId }, { invoiceId });
    });
  }

  // NFR-013: claim the idempotency key inside the checkout transaction.
  async tryClaimCheckout(tenantId: string, key: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // L-09: opportunistic sweep keeps the table bounded (spec: 24 h replay).
      await em.query(
        "DELETE FROM checkout_idempotency WHERE tenant_id = $1 AND created_at < now() - interval '24 hours'",
        [tenantId]
      );
      const rows: { key: string }[] = await em.query(
        'INSERT INTO checkout_idempotency (tenant_id, key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key',
        [tenantId, key]
      );
      return rows.length > 0;
    });
  }

  async getCheckoutReplay(tenantId: string, key: string): Promise<unknown | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: { response: unknown }[] = await em.query(
        'SELECT response FROM checkout_idempotency WHERE tenant_id = $1 AND key = $2',
        [tenantId, key]
      );
      return rows[0] ? rows[0].response : undefined;
    });
  }

  async completeCheckout(tenantId: string, key: string, orderNumber: string, response: unknown): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE checkout_idempotency SET order_number = $3, response = $4, completed_at = now() WHERE tenant_id = $1 AND key = $2',
        [tenantId, key, orderNumber, JSON.stringify(response)]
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
      const credits = await em
        .getRepository(InvoiceEntity)
        .find({ where: { tenantId, type: 'credit' } });
      const creditNotes: CreditNoteRecord[] = credits
        .filter((c) => c.createdAt.getTime() >= from.getTime() && c.createdAt.getTime() <= to.getTime())
        .map((c) => ({
          id: c.id,
          tenantId: c.tenantId,
          number: c.number,
          invoiceNumber: c.number,
          amountPaisa: c.totalPaisa,
          refundMethod: 'cash' as const, // TODO: persist refund method (payments.refunds JSON)
          createdAt: c.createdAt.toISOString()
        }));
      return { orders: orders.map((o) => this.orderToRecord(o)), creditNotes };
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

  // Public tracking: SECURITY DEFINER function (migration 005) reads the row
  // across tenants without weakening RLS for the application role.
  async findOrderPublic(number: string, phone: string): Promise<OrderRecord | undefined> {
    const rows = await this.dataSource.query('SELECT * FROM order_public_lookup($1, $2)', [number, phone]);
    if (!rows || rows.length === 0) return undefined;
    const o = rows[0] as {
      id: string; tenant_id: string; number: string; status: string;
      timeline: { status: string; at: string; by: string }[]; tracking_no: string | null;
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
      createdAt: new Date().toISOString()
    };
  }
}
