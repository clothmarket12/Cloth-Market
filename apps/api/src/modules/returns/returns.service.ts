import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../database/tx-context';
import { CatalogRepository } from '../catalog/catalog.repository';
import { NotificationService } from '../notifications/notifications.service';

// FR-ORD-008: shop-side view + resolution of customer return requests.
@Injectable()
export class ReturnsService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly notifications: NotificationService,
    private readonly audit: AuditService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async list(tenantId: string, status?: string): Promise<unknown> {
    if (!this.dataSource) return { data: [], meta: { total: 0 } };
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const rows = await em.query(
        `SELECT rr.id::text AS id,
                rr.order_item_id::text AS order_item_id,
                rr.customer_phone,
                rr.reason,
                rr.requested_qty,
                rr.status,
                rr.resolution,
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
          LIMIT 200`,
        [tenantId, status ?? null]
      );
      return { data: rows, meta: { total: rows.length } };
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
        item_id: string;
        qty: number;
        status: string;
        customer_phone: string;
        order_number: string;
      }[] = await em.query(
        `SELECT rr.id::text AS id, rr.order_item_id::text AS item_id, rr.requested_qty AS qty, rr.status,
                rr.customer_phone, o.number AS order_number
           FROM return_requests rr
           JOIN orders o ON o.id = rr.order_id
          WHERE rr.id = $1 AND rr.tenant_id = $2
            FOR UPDATE OF rr`,
        [requestId, tenantId]
      );
      const req = reqs[0];
      if (!req) throw new HttpException({ code: 'RETURN_NOT_FOUND', message: 'Return request not found' }, 404);
      if (req.status !== 'pending') {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Return request already resolved' }, 409);
      }

      // BR-05: bounding ledger — never allow more than the sold quantity back.
      const ledger: { returned_qty: number }[] = await em.query(
        `INSERT INTO order_item_returns (order_item_id, tenant_id, returned_qty, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (order_item_id)
         DO UPDATE SET returned_qty = order_item_returns.returned_qty + EXCLUDED.returned_qty,
                       updated_at = now()
         WHERE order_item_returns.returned_qty + EXCLUDED.returned_qty
               <= (SELECT qty FROM order_items WHERE id = order_item_returns.order_item_id)
         RETURNING returned_qty`,
        [req.item_id, tenantId, req.qty]
      );
      if (!ledger[0]) {
        throw new HttpException({ code: 'QTY_EXCEEDS', message: 'Returned quantity exceeds the sale' }, 400);
      }

      if (input.restock) {
        const variants: { variant_id: string }[] = await em.query(
          'SELECT variant_id::text AS variant_id FROM order_items WHERE id = $1 AND tenant_id = $2',
          [req.item_id, tenantId]
        );
        if (!variants[0]?.variant_id) {
          throw new HttpException({ code: 'VARIANT_NOT_FOUND', message: 'Variant no longer exists' }, 404);
        }
        await this.catalog.adjustStock(tenantId, variants[0].variant_id, req.qty, 'return', 'return request ' + requestId, 'staff');
      }

      await em.query(
        `UPDATE return_requests
            SET status = 'approved', resolution = $3, resolved_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2`,
        [requestId, tenantId, input.resolution ?? null]
      );
      // FR-NTF-002: customer-facing resolution notification (dev SMS log).
      await this.notifications.send({
        tenantId,
        channel: 'sms',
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
      return { approved: true, returned_qty: ledger[0].returned_qty };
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
      const raw: { status: string }[] = await em.query(
        `UPDATE return_requests
            SET status = 'rejected', resolution = $3, resolved_at = now(), updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
          RETURNING status`,
        [requestId, tenantId, note ?? null]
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
      this.audit.record({ actor: userId, tenantId, action: 'return.reject', resource: 'return/' + requestId, reason: note });
      return { rejected: true };
    });
  }
}
