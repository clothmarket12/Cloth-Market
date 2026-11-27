import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../database/tx-context';
import { CatalogRepository } from '../catalog/catalog.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository } from '../orders/orders.repository';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// FR-ORD-008: shop-side view + resolution of customer return requests.
@Injectable()
export class ReturnsService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    @Optional() private readonly orders?: OrdersRepository,
    @Optional() private readonly customers?: CustomerRepository,
    @Optional() private readonly loyalty?: LoyaltyRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async list(tenantId: string, status?: string, page = 1, pageSize = 50): Promise<unknown> {
    if (!this.dataSource) return { data: [], meta: { total: 0, page, page_size: pageSize } };
    // APIDB-015: real pagination with a true COUNT(*) total; the old LIMIT 200
    // made older pending returns invisible and meta.total was the page length.
    const size = Math.min(Math.max(Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : 50, 1), 200);
    const p = Math.max(Number.isFinite(page) && page > 0 ? Math.floor(page) : 1, 1);
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const countRows: { n: string }[] = await em.query(
        `SELECT count(*)::text AS n
           FROM return_requests rr
          WHERE rr.tenant_id = $1
            AND ($2::text IS NULL OR rr.status = $2)`,
        [tenantId, status ?? null]
      );
      const rows = await em.query(
        `SELECT rr.id::text AS id,
                rr.order_item_id::text AS order_item_id,
                rr.customer_phone,
                rr.reason,
                rr.requested_qty,
                rr.status,
                rr.resolution,
                rr.rejection_note,
                rr.resolved_by::text AS resolved_by,
                rr.created_at::text AS created_at,
                o.number AS order_number,
                i.name_snapshot AS item_name,
                i.sku_snapshot AS sku
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
           JOIN order_items i ON i.id = rr.order_item_id
          WHERE rr.tenant_id = $1
            AND ($2::text IS NULL OR rr.status = $2)
          ORDER BY rr.created_at DESC
          LIMIT $3 OFFSET $4`,
        [tenantId, status ?? null, size, (p - 1) * size]
      );
      return {
        data: rows,
        meta: { total: Number(countRows[0]?.n ?? 0), page: p, page_size: size }
      };
    });
  }

  async approve(
    tenantId: string,
    userId: string,
    requestId: string,
    input: { restock?: boolean; resolution?: 'refund' | 'replace' }
  ): Promise<unknown> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const reqs: {
        id: string;
        order_id: string;
        item_id: string;
        qty: number;
        status: string;
        customer_phone: string;
        order_number: string;
        order_status: string;
        subtotal_paisa: number;
        discount_paisa: number;
        tax_paisa: number;
        total_paisa: number;
        paid_paisa: number;
        item_status: string;
        unit_price_paisa: number;
        item_qty: number;
        item_discount_paisa: number;
        item_tax_paisa: number;
      }[] = await em.query(
        `SELECT rr.id::text AS id, rr.order_id::text AS order_id, rr.order_item_id::text AS item_id, rr.requested_qty AS qty, rr.status,
                rr.customer_phone, o.number AS order_number, o.status AS order_status,
                o.subtotal_paisa, o.discount_paisa, o.tax_paisa, o.total_paisa, o.paid_paisa,
                i.status AS item_status, i.unit_price_paisa, i.qty AS item_qty, i.discount_paisa AS item_discount_paisa, i.tax_paisa AS item_tax_paisa
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
           JOIN order_items i ON i.id = rr.order_item_id
          WHERE rr.id = $1 AND rr.tenant_id = $2
            FOR UPDATE OF rr, o`,
        [requestId, tenantId]
      );
      const req = reqs[0];
      if (!req) throw new HttpException({ code: 'RETURN_NOT_FOUND', message: 'Return request not found' }, 404);
      if (req.status !== 'pending') {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Return request already resolved' }, 409);
      }
      if (
        req.order_status === 'cancelled' ||
        req.order_status === 'returned' ||
        req.item_status === 'restored'
      ) {
        throw new HttpException(
          { code: 'ORDER_NOT_ELIGIBLE', message: 'Cannot approve return on a cancelled or already restored order' },
          409
        );
      }

      // DB-008: single writer (apply_order_item_return) for the return
      // ledger + order_items. The function raises QTY_EXCEEDS on bound
      // violation for both the INSERT and the UPDATE branch and mirrors the
      // ledger value onto order_items.returned_qty.
      let newReturnedQty: number;
      try {
        const applied: { returned_qty: number }[] = await em.query(
          'SELECT apply_order_item_return($1, $2, $3) AS returned_qty',
          [req.item_id, tenantId, req.qty]
        );
        newReturnedQty = Number(applied[0]?.returned_qty ?? 0);
      } catch (err) {
        if (err instanceof Error && err.message.includes('QTY_EXCEEDS')) {
          throw new HttpException({ code: 'QTY_EXCEEDS', message: 'Returned quantity exceeds the sale' }, 400);
        }
        throw err;
      }

      // F-08: When all items on a delivered order have been returned, transition the order to 'returned'.
      const remRows: { remaining: string }[] = await em.query(
        `SELECT COALESCE(SUM(oi.qty - COALESCE(oir.returned_qty, 0)), 0)::text AS remaining
         FROM order_items oi
         LEFT JOIN order_item_returns oir ON oir.order_item_id = oi.id
         WHERE oi.order_id = $1 AND oi.tenant_id = $2`,
        [req.order_id, tenantId]
      );
      if (Number(remRows[0]?.remaining ?? 1) <= 0) {
        await em.query(
          `UPDATE orders
           SET status = 'returned',
               timeline = COALESCE(timeline, '[]'::jsonb) || $3::jsonb,
               updated_at = now()
           WHERE id = $1 AND tenant_id = $2 AND status = 'delivered'`,
          [req.order_id, tenantId, JSON.stringify([{ status: 'returned', at: new Date().toISOString(), by: userId }])]
        );
      }

      if (input.restock) {
        const variants: { variant_id: string }[] = await em.query(
          'SELECT variant_id::text AS variant_id FROM order_items WHERE id = $1 AND tenant_id = $2',
          [req.item_id, tenantId]
        );
        if (!variants[0]?.variant_id) {
          throw new HttpException({ code: 'VARIANT_NOT_FOUND', message: 'Variant no longer exists' }, 404);
        }
        await this.catalog.adjustStock(tenantId, variants[0].variant_id, req.qty, 'return', 'return request ' + requestId, userId);
      }

      const resolvedByUuid = UUID_RE.test(userId) ? userId : null;
      await em.query(
        `UPDATE return_requests
            SET status = 'approved',
                resolution = $3,
                resolved_by = $4,
                resolved_at = now(),
                updated_at = now()
          WHERE id = $1 AND tenant_id = $2`,
        [requestId, tenantId, input.resolution ?? 'refund', resolvedByUuid]
      );

      // H-08 / F-019 / F-021: When resolution is refund AND payment was actually collected (paid > 0),
      // compute the exact per-line refund and record a credit note + spend/loyalty reversal.
      const paid = Number(req.paid_paisa ?? 0);
      if ((input.resolution ?? 'refund') === 'refund' && this.orders && paid > 0) {
        const subtotal = Number(req.subtotal_paisa ?? 0);
        const discount = Number(req.discount_paisa ?? 0);
        const itemQty = Math.max(1, Number(req.item_qty ?? req.qty ?? 1));
        const lineGross = Number(req.unit_price_paisa ?? 0) * itemQty;
        const itemDiscount =
          Number(req.item_discount_paisa ?? 0) ||
          (subtotal > 0 ? Math.round((lineGross * discount) / subtotal) : 0);
        const itemTax = Number(req.item_tax_paisa ?? 0);
        const linePaidTotal = Math.max(0, lineGross - itemDiscount + itemTax);
        const rawRefund = Math.round((linePaidTotal * Number(req.qty ?? 1)) / itemQty);
        const refundAmountPaisa = Math.min(paid, rawRefund);
        if (refundAmountPaisa > 0) {
          const saleInvoice = await this.orders.findInvoiceByOrder(tenantId, req.order_id);
          const cnNumber = await this.orders.nextNumber(tenantId, 'CN');
          await this.orders.addCreditNote({
            id: randomUUID(),
            tenantId,
            orderId: req.order_id,
            number: cnNumber,
            invoiceNumber: saleInvoice?.number ?? req.order_number,
            amountPaisa: refundAmountPaisa,
            refundMethod: 'original',
            createdAt: new Date().toISOString()
          });
          await this.orders.setPaidPaisa(tenantId, req.order_id, Math.max(0, paid - refundAmountPaisa));
          // P4-H03: Reverse customer spend and claw back earned loyalty points on refunded return.
          if (req.customer_phone) {
            const isFullOrderReturn = Number(remRows[0]?.remaining ?? 1) <= 0;
            await this.customers?.reverseOnRefund(tenantId, req.customer_phone, refundAmountPaisa, isFullOrderReturn);
            const loyaltyCfg = (await this.loyalty?.getConfig(tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
            const points = Math.floor(refundAmountPaisa / loyaltyCfg.earnDivisorPaisa);
            if (points > 0) {
              await this.loyalty?.clawback(tenantId, req.customer_phone, points, 'return_refund', req.order_id);
            }
            // loy-01: credit redeemed points back when the full order is returned.
            if (isFullOrderReturn) {
              const order = await this.orders?.findOrder(tenantId, req.order_id);
              const redeemedPaisa = order?.loyaltyRedeemedPaisa ?? 0;
              if (redeemedPaisa > 0) {
                await this.loyalty?.redeemReversal(
                  tenantId,
                  req.customer_phone,
                  Math.floor(redeemedPaisa / loyaltyCfg.paisaPerPoint),
                  req.order_id
                );
              }
            }
          }
        }
      }
      // FR-NTF-002: customer-facing resolution notification (dev SMS log).
      await this.notifications.send({
        tenantId,
        channel: 'sms',
        template: 'return_approved',
        recipient: req.customer_phone,
        payload: { order: req.order_number, resolution: input.resolution ?? 'refund' }
      });
      // E12: mirror the approval into the customer's in-app inbox.
      await this.notifications.send({
        tenantId,
        channel: 'in_app',
        template: 'return_approved',
        recipient: req.customer_phone,
        payload: { order: req.order_number, resolution: input.resolution ?? 'refund' }
      });
      this.audit.record({
        actor: userId,
        tenantId,
        action: 'return.approve',
        resource: 'return/' + requestId,
        reason: input.resolution ?? ('restock=' + String(!!input.restock))
      });
      return { approved: true, returned_qty: newReturnedQty };
    });
  }

  async reject(tenantId: string, userId: string, requestId: string, note?: string): Promise<unknown> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const reqs: { customer_phone: string; order_number: string }[] = await em.query(
        `SELECT rr.customer_phone, o.number AS order_number
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
          WHERE rr.id = $1 AND rr.tenant_id = $2`,
        [requestId, tenantId]
      );
      const resolvedByUuid = UUID_RE.test(userId) ? userId : null;
      // F-059: Store free-text rejection reason in rejection_note (leaving resolution NULL) and record resolved_by.
      const raw: { status: string }[] = await em.query(
        `UPDATE return_requests
            SET status = 'rejected',
                rejection_note = $3,
                resolved_by = $4,
                resolved_at = now(),
                updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
          RETURNING status`,
        [requestId, tenantId, note ?? null, resolvedByUuid]
      );
      // UPDATE ... RETURNING rows come back one level deeper (admin pattern).
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      if (!rows || rows.length === 0) {
        const exists: { status: string }[] = await em.query(
          'SELECT status FROM return_requests WHERE id = $1 AND tenant_id = $2',
          [requestId, tenantId]
        );
        if (!exists[0]) throw new HttpException({ code: 'RETURN_NOT_FOUND', message: 'Return request not found' }, 404);
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Return request already resolved' }, 409);
      }
      // FR-NTF-002: customer-facing rejection notification (dev SMS log).
      await this.notifications.send({
        tenantId,
        channel: 'sms',
        template: 'return_rejected',
        recipient: reqs[0]?.customer_phone ?? '',
        payload: { order: reqs[0]?.order_number ?? '', reason: note ?? 'not specified' }
      });
      // E12: mirror the rejection into the customer's in-app inbox.
      await this.notifications.send({
        tenantId,
        channel: 'in_app',
        template: 'return_rejected',
        recipient: reqs[0]?.customer_phone ?? '',
        payload: { order: reqs[0]?.order_number ?? '', reason: note ?? 'not specified' }
      });
      this.audit.record({ actor: userId, tenantId, action: 'return.reject', resource: 'return/' + requestId, reason: note });
      return { rejected: true };
    });
  }
}
