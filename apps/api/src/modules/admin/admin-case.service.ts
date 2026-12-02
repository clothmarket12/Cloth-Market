// ARCH-008 (6.1) admin.service.ts split: case half.
// Dispute & content moderation queue (list/resolve/detail/remedy/moderate/bulk)
// plus owner/reporter contact lookups for resolution notifications.
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { withTx } from '../../database/tx-context';
import { OrdersRepository } from '../orders/orders.repository';
import { OrdersService } from '../orders/orders.service';
import { CustomerRepository } from '../customers/customer.repository';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { AuthService } from '../auth/auth.service';
import { WebhooksService } from '../integrations/webhooks.service';
import { resolveAdminActorId } from './admin.util';

@Injectable()
export class AdminCaseService {
  constructor(
    private readonly ordersRepo: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly customersRepo: CustomerRepository,
    private readonly loyaltyRepo: LoyaltyRepository,
    private readonly notifications: NotificationService,
    private readonly auth: AuthService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    // AUD-C4-012: webhook feed parity with cancel/void/returns. Optional so
    // unit constructions without the integrations module still work (dispatch
    // is a no-op without an outbox/DB).
    @Optional() private readonly webhooks?: WebhooksService
  ) {}


async listReports(
    filters: { kind?: 'dispute' | 'content'; status?: 'open' | 'resolved' | 'dismissed' },
    page: number,
    pageSize: number
  ): Promise<{
    data: {
      id: string;
      tenantId: string | null;
      tenantName: string | null;
      kind: string;
      targetType: string;
      targetId: string;
      reason: string;
      status: string;
      resolution: string | null;
      outcome: string | null;
      remedyPaisa: number | null;
      reporterName: string | null;
      reporterPhone: string | null;
      createdAt: string;
      resolvedAt: string | null;
    }[];
    meta: { page: number; page_size: number; total: number };
  }> {
    if (!this.dataSource) return { data: [], meta: { page, page_size: pageSize, total: 0 } };
    const kind = filters.kind ?? null;
    const status = filters.status ?? null;
    const rows: {
      id: string;
      tenantId: string | null;
      tenantName: string | null;
      kind: string;
      targetType: string;
      targetId: string;
      reason: string;
      status: string;
      resolution: string | null;
      outcome: string | null;
      remedyPaisa: number | null;
      reporterName: string | null;
      reporterPhone: string | null;
      createdAt: Date | string;
      resolvedAt: Date | string | null;
    }[] = await this.dataSource.query(
      `SELECT r.id::text AS id,
              r.tenant_id::text AS "tenantId",
              t.name AS "tenantName",
              r.kind,
              r.target_type AS "targetType",
              r.target_id AS "targetId",
              r.reason,
              r.status::text AS status,
              r.resolution,
              r.outcome,
              r.remedy_paisa AS "remedyPaisa",
              u.name AS "reporterName",
              COALESCE(r.reporter_phone, u.phone) AS "reporterPhone",
              r.created_at AS "createdAt",
              r.resolved_at AS "resolvedAt"
         FROM reports r
         LEFT JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN users u ON u.id = r.reporter_user_id
        WHERE ($1::text IS NULL OR r.kind = $1)
          AND ($2::text IS NULL OR r.status::text = $2)
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $3 OFFSET $4`,
      [kind, status, pageSize, (page - 1) * pageSize]
    );
    const countRows: { total: number }[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS total
         FROM reports r
        WHERE ($1::text IS NULL OR r.kind = $1)
          AND ($2::text IS NULL OR r.status::text = $2)`,
      [kind, status]
    );
    return {
      data: rows.map((r) => ({
        ...r,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date(0).toISOString(),
        resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null
      })),
      meta: { page, page_size: pageSize, total: Number(countRows?.[0]?.total ?? 0) }
    };
  }

async resolveReport(
    reportId: string,
    action: 'resolve' | 'dismiss',
    resolution: string | null,
    actor: string,
    ruling?: 'ruled_buyer' | 'ruled_shop' | null
  ): Promise<{
    id: string;
    tenantId: string | null;
    status: string;
    resolution: string | null;
    resolvedAt: string | null;
    reporterUserId: string | null;
    targetId: string;
    outcome: string | null;
  }> {
    if (!this.dataSource) {
      throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    }
    const cleanResolution = resolution ? resolution.trim() : null;
    // The enum values are 'resolved'/'dismissed' while the API actions are
    // 'resolve'/'dismiss' — map before the parameterized enum cast.
    const nextStatus = action === 'resolve' ? 'resolved' : 'dismissed';
    // Guarded update: the status = 'open' predicate makes resolution idempotent
    // at the database level, so concurrent resolves cannot double-fire.
    const raw = await this.dataSource.query(
      `UPDATE reports
          SET status = $2::report_status,
              resolution = $3,
              resolved_at = now(),
              resolved_by = $4,
              outcome = COALESCE($5, CASE WHEN $2::report_status = 'resolved' THEN 'resolved' ELSE 'dismissed' END)
        WHERE id = $1::uuid AND status = 'open'
        RETURNING id::text AS id, tenant_id::text AS "tenantId", status::text AS status,
                  resolution, outcome, resolved_at AS "resolvedAt",
                  reporter_user_id::text AS "reporterUserId", target_id AS "targetId"`,
      [reportId, nextStatus, cleanResolution, resolveAdminActorId(actor), ruling ?? null]
    );
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    const row = rows?.[0];
    if (!row) {
      const existing: { status: string }[] = await this.dataSource.query(
        'SELECT status::text AS status FROM reports WHERE id = $1::uuid LIMIT 1',
        [reportId]
      );
      if (existing.length === 0) {
        throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      }
      throw new HttpException(
        { code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' },
        409
      );
    }
    // adm-16: a ruling notifies the order's customer (best-effort).
    if (ruling && row.tenantId) {
      try {
        const t = await this.dataSource.query('SELECT platform_report_target($1::uuid) AS target', [reportId]);
        const tRows = Array.isArray(t?.[0]) ? t[0] : t;
        const target = tRows?.[0]?.target as { order?: { number?: string; customerSnapshot?: { phone?: string } } } | null;
        const phone = target?.order?.customerSnapshot?.phone;
        if (phone) {
          await this.notifications.send({
            tenantId: row.tenantId,
            channel: 'sms',
            template: 'dispute_ruling',
            recipient: phone,
            payload: { order: target?.order?.number ?? '', resolution: cleanResolution ?? ruling }
          });
        }
      } catch {
        // Notification is best-effort; the resolution is already committed.
      }
    }
    return {
      id: row.id,
      tenantId: row.tenantId ?? null,
      status: row.status,
      resolution: row.resolution ?? null,
      resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
      reporterUserId: row.reporterUserId ?? null,
      targetId: row.targetId,
      outcome: row.outcome ?? null
    };
  }

async getReportDetail(reportId: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT r.id::text AS id, r.tenant_id::text AS "tenantId", t.name AS "tenantName",
              r.kind, r.target_type AS "targetType", r.target_id AS "targetId", r.reason,
              r.status::text AS status, r.resolution, r.outcome,
              r.remedy_paisa AS "remedyPaisa",
              COALESCE(r.reporter_phone, u.phone) AS "reporterPhone",
              u.name AS "reporterName", rb.name AS "resolvedByName",
              r.created_at AS "createdAt", r.resolved_at AS "resolvedAt"
         FROM reports r
         LEFT JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN users u ON u.id = r.reporter_user_id
         LEFT JOIN users rb ON rb.id = r.resolved_by
        WHERE r.id = $1::uuid
        LIMIT 1`,
      [reportId]
    );
    if (!rows[0]) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    const [targetRows, history] = await Promise.all([
      this.dataSource.query('SELECT platform_report_target($1::uuid) AS target', [reportId]),
      this.dataSource.query(
        `SELECT created_at AS at, actor, action, reason, after
           FROM audit_log WHERE resource = $1 ORDER BY created_at ASC`,
        ['report/' + reportId]
      )
    ]);
    const tNorm = Array.isArray(targetRows?.[0]) ? targetRows[0] : targetRows;
    return { ...rows[0], target: tNorm?.[0]?.target ?? null, history };
  }

async remedyReport(
    reportId: string,
    action: 'refund' | 'cancel',
    amountPaisa: number | null,
    note: string | null,
    actor: string
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const cleanNote = note?.trim() ? note.trim() : null;
    const actorUuid = resolveAdminActorId(actor);
    if (action === 'refund') {
      if (amountPaisa === null || !Number.isInteger(amountPaisa) || amountPaisa <= 0) {
        throw new HttpException({ code: 'INVALID_AMOUNT', message: 'amount_paisa must be a positive integer' }, 400);
      }
      return this.refundDispute(reportId, amountPaisa, cleanNote, actorUuid);
    }
    return this.cancelDispute(reportId, cleanNote, actorUuid);
  }

private async lockReportTarget(
    em: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    reportId: string
  ): Promise<{ id: string; tenantId: string; kind: string; targetType: string; targetId: string; status: string }> {
    const raw = await em.query(
      `SELECT r.id::text AS id, r.tenant_id::text AS "tenantId", r.kind, r.target_type AS "targetType",
              r.target_id AS "targetId", r.status::text AS status
         FROM reports r WHERE r.id = $1::uuid FOR UPDATE`,
      [reportId]
    );
    const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
    const report = (rows as Record<string, unknown>[])?.[0] as { id: string; tenantId: string; kind: string; targetType: string; targetId: string; status: string } | undefined;
    if (!report) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    if (report.status !== 'open') throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' }, 409);
    if (report.kind !== 'dispute' || report.targetType !== 'order') {
      throw new HttpException({ code: 'NOT_A_DISPUTE', message: 'Only open order disputes can be remedied' }, 409);
    }
    return report;
  }

private async refundDispute(reportId: string, amountPaisa: number, note: string | null, actorUuid: string | null): Promise<Record<string, unknown>> {
    return withTx(this.dataSource!, async (em) => {
      const report = await this.lockReportTarget(em, reportId);
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', report.tenantId]);
      const oRaw = await em.query(
        `SELECT o.id::text AS id, o.number, o.paid_paisa AS "paidPaisa", o.status::text AS status,
                o.customer_snapshot AS "customerSnapshot",
                COALESCE(o.loyalty_redeemed_paisa, 0) AS "loyaltyRedeemedPaisa",
                o.loyalty_redeemed_points AS "loyaltyRedeemedPoints",
                o.loyalty_earned_points AS "loyaltyEarnedPoints"
           FROM orders o WHERE o.tenant_id = $1::uuid AND o.number = $2 FOR UPDATE`,
        [report.tenantId, report.targetId]
      );
      const oRows = Array.isArray((oRaw as unknown[])?.[0]) ? (oRaw as unknown[])[0] : oRaw;
      const order = (oRows as Record<string, unknown>[])?.[0] as {
        id: string; number: string; paidPaisa: string | number; customerSnapshot: { phone?: string };
        loyaltyRedeemedPaisa: string | number; loyaltyRedeemedPoints: string | number | null;
        loyaltyEarnedPoints: string | number | null;
      } | undefined;
      if (!order) throw new HttpException({ code: 'ORDER_NOT_FOUND', message: 'Disputed order not found' }, 404);
      const paid = Number(order.paidPaisa ?? 0);
      if (paid <= 0) throw new HttpException({ code: 'NOTHING_TO_REFUND', message: 'Order has no collected payment to refund' }, 409);
      const refundPaisa = Math.min(amountPaisa, paid); // cap at collected, same rule as returns
      const saleInvoice = await this.ordersRepo.findInvoiceByOrder(report.tenantId, order.id);
      const cnNumber = await this.ordersRepo.nextNumber(report.tenantId, 'CN');
      await this.ordersRepo.addCreditNote({
        id: randomUUID(), tenantId: report.tenantId, orderId: order.id, number: cnNumber,
        invoiceNumber: saleInvoice?.number ?? order.number, amountPaisa: refundPaisa,
        refundMethod: 'original', createdAt: new Date().toISOString()
      });
      await this.ordersRepo.setPaidPaisa(report.tenantId, order.id, Math.max(0, paid - refundPaisa));
      // SYS4-FIN-001: a dispute refund reduces commission like every other
      // refund path (returns/pos), prorated against the PRE-REFUND collected
      // snapshot (the `paid` var captured before setPaidPaisa) so a partial
      // refund never over-reverses. No-op for orders that never earned
      // commission (POS or not-yet-delivered).
      await this.ordersRepo.reverseCommission?.(report.tenantId, order.id, refundPaisa, paid);
      // AUD-C3-012: a FULL dispute refund must mirror the order-cancel fix
      // (AUD-C2-010) — otherwise payments.status stays 'paid' while paid_paisa
      // is 0 and a full credit note exists. markPaymentsRefunded joins the
      // ambient withTx transaction (no partial-refund status exists yet).
      if (refundPaisa >= paid) {
        await this.ordersRepo.markPaymentsRefunded?.(report.tenantId, order.id, 'dispute_refund');
      }
      // AUD-C4-012: a dispute refund moves the same money as a cancel refund,
      // so enqueue the same 'order.refunded' event (joins the ambient withTx
      // via the outbox). Previously the dispute path emitted nothing.
      if (refundPaisa > 0) {
        await this.webhooks?.dispatch(report.tenantId, 'order.refunded', {
          order: order.number,
          amount_paisa: refundPaisa
        });
      }
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        // SYS2-backend-api-005: a full dispute refund is the same full
        // reversal as cancel/void/return and must decrement the customer's
        // total_orders exactly like they do (refund-accounting passes
        // isFullReturn, orders.service passes true). Partial refunds keep it.
        await this.customersRepo.reverseOnRefund(report.tenantId, phone, refundPaisa, refundPaisa >= paid);
        // SYS2-backend-api-002: the earned-points clawback must use the
        // TENANT's earnDivisorPaisa (the same config cancel/void/returns
        // read), not the legacy shared default. The redeemed-points side
        // below already does; this closes the earn-side drift.
        const loyaltyCfg = (await this.loyaltyRepo.getConfig(report.tenantId)) ?? DEFAULT_LOYALTY_CONFIG;
        // SYS2-backend-api-006: a FULL refund claws back the exact points the
        // sale awarded (persisted at award time regardless of later divisor
        // changes); a partial refund keeps the proportional reconstruction.
        const persistedEarned =
          order.loyaltyEarnedPoints === null || order.loyaltyEarnedPoints === undefined
            ? null
            : Number(order.loyaltyEarnedPoints);
        const points =
          refundPaisa >= paid && persistedEarned !== null && Number.isFinite(persistedEarned)
            ? Math.max(0, Math.floor(persistedEarned))
            : Math.floor(refundPaisa / loyaltyCfg.earnDivisorPaisa);
        if (points > 0) await this.loyaltyRepo.clawback(report.tenantId, phone, points, 'dispute_refund', order.id);
        // loy-01 parity with the returns service: a FULL refund reverses the
        // points redeemed on the order too (review fix — the plan omitted it).
        if (refundPaisa >= paid) {
          const redeemedPaisa = Number(order.loyaltyRedeemedPaisa ?? 0);
          // SYS-API-002: exact points when persisted; legacy fallback only.
          const storedPoints =
            order.loyaltyRedeemedPoints === null || order.loyaltyRedeemedPoints === undefined
              ? null
              : Number(order.loyaltyRedeemedPoints);
          const points =
            storedPoints !== null && Number.isFinite(storedPoints)
              ? Math.max(0, Math.floor(storedPoints))
              : Math.floor(redeemedPaisa / loyaltyCfg.paisaPerPoint);
          if (redeemedPaisa > 0 || points > 0) {
            await this.loyaltyRepo.redeemReversal(report.tenantId, phone, points, order.id);
          }
        }
      }
      await em.query(
        `UPDATE orders SET timeline = COALESCE(timeline, '[]'::jsonb) || $3::jsonb, updated_at = now()
          WHERE id = $1::uuid AND tenant_id = $2::uuid`,
        // SYS4-XSYS-002: a readable actor label instead of a bare platform-admin
        // UUID, consistent with the storefront 'customer' label.
        [order.id, report.tenantId, JSON.stringify([{ status: 'refunded', at: new Date().toISOString(), by: actorUuid ? 'admin' : undefined, amountPaisa: refundPaisa, note }])]
      );
      const resolution = note ?? 'Dispute refund of ' + refundPaisa + ' paisa';
      const updRaw = await em.query(
        `UPDATE reports SET status = 'resolved', outcome = 'refunded', remedy_paisa = $2,
                resolution = $3, resolved_by = $4, resolved_at = now()
          WHERE id = $1::uuid AND status = 'open' RETURNING tenant_id::text AS "tenantId"`,
        [reportId, refundPaisa, resolution, actorUuid]
      );
      const updRows = Array.isArray((updRaw as unknown[])?.[0]) ? (updRaw as unknown[])[0] : updRaw;
      if (!(updRows as Record<string, unknown>[])?.[0]) {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report was resolved concurrently' }, 409);
      }
      if (phone) {
        const payload = { order: order.number, amount: (refundPaisa / 100).toFixed(2) + ' PKR' };
        await this.notifications.send({ tenantId: report.tenantId, channel: 'sms', template: 'dispute_refunded', recipient: phone, payload });
        await this.notifications.send({ tenantId: report.tenantId, channel: 'in_app', template: 'dispute_refunded', recipient: phone, payload });
      }
      return { id: reportId, tenantId: report.tenantId, status: 'resolved', outcome: 'refunded', remedyPaisa: refundPaisa, resolution };
    });
  }

private async cancelDispute(reportId: string, note: string | null, actorUuid: string | null): Promise<Record<string, unknown>> {
    return withTx(this.dataSource!, async (em) => {
      const report = await this.lockReportTarget(em, reportId);
      // adm-16 review fix: orders carries fail-closed RLS — the admin JWT has
      // no tenant claim, so the GUC must be set before any order read.
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', report.tenantId]);
      const oRaw = await em.query(
        `SELECT o.id::text AS id, o.number, o.customer_snapshot AS "customerSnapshot"
           FROM orders o WHERE o.tenant_id = $1::uuid AND o.number = $2 LIMIT 1`,
        [report.tenantId, report.targetId]
      );
      const oRows = Array.isArray((oRaw as unknown[])?.[0]) ? (oRaw as unknown[])[0] : oRaw;
      const order = (oRows as Record<string, unknown>[])?.[0] as { id: string; number: string; customerSnapshot: { phone?: string } } | undefined;
      if (!order) throw new HttpException({ code: 'ORDER_NOT_FOUND', message: 'Disputed order not found' }, 404);
      try {
        // Reuses the battle-tested cancel: guarded transition + atomic stock
        // restore + spend/loyalty reversal (OrdersService.cancel).
        await this.ordersService.cancel(report.tenantId, order.id, note ?? 'Cancelled via dispute case ' + reportId, actorUuid ?? 'admin');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('INVALID_TRANSITION')) {
          throw new HttpException({ code: 'INVALID_TRANSITION', message: 'Order cannot be cancelled in its current state' }, 409);
        }
        throw err;
      }
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        await this.notifications.send({ tenantId: report.tenantId, channel: 'sms', template: 'order_cancelled', recipient: phone, payload: { order: order.number } });
      }
      const resolution = note ?? 'Order cancelled via dispute case';
      const updRaw = await em.query(
        `UPDATE reports SET status = 'resolved', outcome = 'cancelled', resolution = $2, resolved_by = $3, resolved_at = now()
          WHERE id = $1::uuid AND status = 'open' RETURNING tenant_id::text AS "tenantId"`,
        [reportId, resolution, actorUuid]
      );
      const updRows = Array.isArray((updRaw as unknown[])?.[0]) ? (updRaw as unknown[])[0] : updRaw;
      if (!(updRows as Record<string, unknown>[])?.[0]) {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report was resolved concurrently' }, 409);
      }
      return { id: reportId, tenantId: report.tenantId, status: 'resolved', outcome: 'cancelled', resolution };
    });
  }

async moderateReport(reportId: string, action: 'approve' | 'remove' | 'ban', note: string | null, actor: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    try {
      const raw = await this.dataSource.query(
        'SELECT platform_moderate_target($1::uuid, $2, $3, $4) AS result',
        [reportId, action, resolveAdminActorId(actor), note?.trim() || null]
      );
      const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
      const result = (rows as Record<string, unknown>[])?.[0]?.result as { id?: string; outcome?: string; tenantId?: string | null; targetType?: string; targetId?: string; blockedOwner?: string | null } | undefined;
      if (!result?.id) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      // adm-04 parity: a banned owner's refresh sessions are revoked so a
      // blocked account cannot mint new access tokens.
      if (result.blockedOwner) await this.auth.revokeRefreshToken(undefined, result.blockedOwner);
      // adm-16 review fix: expose the owner-block outcome to the caller.
      return { id: result.id, outcome: result.outcome, tenantId: result.tenantId ?? null, targetType: result.targetType, targetId: result.targetId, blockedOwner: result.blockedOwner ?? null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('REPORT_NOT_FOUND')) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      if (message.includes('ALREADY_RESOLVED')) throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' }, 409);
      if (message.includes('NOT_CONTENT_REPORT')) throw new HttpException({ code: 'NOT_CONTENT_REPORT', message: 'Only content reports can be moderated' }, 409);
      if (message.includes('TARGET_NOT_FOUND')) throw new HttpException({ code: 'TARGET_NOT_FOUND', message: 'Reported target no longer exists' }, 404);
      if (message.includes('INVALID_MODERATION_ACTION')) throw new HttpException({ code: 'INVALID_MODERATION_ACTION', message: 'Action must be approve, remove or ban' }, 400);
      if (message.includes('INVALID_TRANSITION')) throw new HttpException({ code: 'INVALID_TRANSITION', message: 'Shop cannot change status in its current state' }, 409);
      throw err;
    }
  }

async bulkReports(ids: string[], action: 'resolve' | 'dismiss' | 'approve' | 'remove' | 'ban', resolution: string | null, actor: string): Promise<{ results: { id: string; ok: boolean; code?: string }[] }> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    try {
      const raw = await this.dataSource.query(
        'SELECT id::text AS id, ok, code FROM platform_reports_bulk($1::uuid[], $2, $3, $4)',
        [ids, action, resolution?.trim() || null, resolveAdminActorId(actor)]
      );
      const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
      return { results: ((rows as { id: string; ok: boolean; code: string }[]) ?? []).map((r) => ({ id: r.id, ok: Boolean(r.ok), code: r.ok ? undefined : r.code })) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('BULK_LIMIT_EXCEEDED')) throw new HttpException({ code: 'BULK_LIMIT_EXCEEDED', message: 'Bulk actions accept 1-100 report ids' }, 400);
      if (message.includes('INVALID_BULK_ACTION')) throw new HttpException({ code: 'INVALID_BULK_ACTION', message: 'Invalid bulk action' }, 400);
      throw err;
    }
  }

async getOwnerContact(tenantId: string): Promise<{ phone: string; email: string | null; locale: string } | undefined> {
    if (!this.dataSource) return undefined;
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT user_id::text AS user_id
         FROM platform_list_staff($1::uuid)
        WHERE role = 'owner' AND COALESCE(invite_status, 'active') = 'active'
        LIMIT 1`,
      [tenantId]
    );
    const userId = rows[0]?.user_id;
    if (!userId) return undefined;
    const users: { phone: string; email: string | null; locale: string }[] = await this.dataSource.query(
      'SELECT phone, email, locale FROM users WHERE id = $1::uuid LIMIT 1',
      [userId]
    );
    return users[0];
  }

async getUserContact(userId: string): Promise<{ phone: string; locale: string } | undefined> {
    if (!this.dataSource) return undefined;
    const rows: { phone: string; locale: string }[] = await this.dataSource.query(
      'SELECT phone, locale FROM users WHERE id = $1::uuid LIMIT 1',
      [userId]
    );
    return rows[0];
  }
}
