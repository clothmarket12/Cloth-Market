import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { getPktDayRange, toPktDateKey } from '@clothmarket/shared';
import { withTx } from '../../database/tx-context';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrdersRepository } from '../orders/orders.repository';
import { formatPktYmdHm } from './sales-export';
import type { SalesReportRow, StatementRow } from './sales-export';

@Injectable()
export class ReportsService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly catalog: CatalogRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private window(from?: string, to?: string): { fromDate: Date; toDate: Date } {
    // F-050: Default 'Today' window aligns to PKT (UTC+05:00) day boundaries instead of server-local TZ.
    const pktToday = getPktDayRange();
    const fromDate = from ? new Date(from) : pktToday.fromDate;
    const toDate = to ? new Date(to) : new Date();
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime()) || fromDate > toDate) {
      throw new HttpException({ code: 'INVALID_DATE_RANGE', message: 'Invalid from/to date parameters' }, 400);
    }
    // Cycle-4: cap the report window so a single request cannot materialize
    // unbounded order rows (KPIs/trend aggregate over the same window).
    const maxDays = Number(process.env.REPORT_MAX_WINDOW_DAYS ?? 366);
    const spanDays = (toDate.getTime() - fromDate.getTime()) / 86_400_000;
    if (Number.isFinite(maxDays) && maxDays > 0 && spanDays > maxDays) {
      throw new HttpException(
        { code: 'INVALID_DATE_RANGE', message: `Report window exceeds the ${Math.floor(maxDays)}-day limit` },
        400
      );
    }
    return { fromDate, toDate };
  }

  // FR-RPT-001: dashboard KPIs.
  async kpis(tenantId: string, from?: string, to?: string): Promise<unknown> {
    const { fromDate, toDate } = this.window(from, to);
    const { orders, creditNotes } = await this.orders.report(tenantId, fromDate, toDate);
    const sales = orders.filter((o) => o.status !== 'cancelled');
    const salesPaisa = sales.reduce((sum, o) => sum + o.totalPaisa, 0);
    const mix: Record<string, number> = {};
    for (const o of sales) {
      for (const p of o.payments) mix[p.method] = (mix[p.method] ?? 0) + p.amountPaisa;
    }
    // P4-M01: Net out refunded credit notes from payment_mix so method breakdown matches net collections.
    for (const cn of creditNotes) {
      const targetOrder = cn.orderId ? sales.find((o) => o.id === cn.orderId) : undefined;
      const method =
        cn.refundMethod === 'cash'
          ? 'cash'
          : (targetOrder?.payments?.[0]?.method ?? 'cash');
      if (mix[method] !== undefined) {
        mix[method] = Math.max(0, mix[method] - cn.amountPaisa);
      }
    }
    const lowStockCount = await this.catalog.countLowStock(tenantId);
    const lowStockItems = await this.catalog.listLowStock(tenantId, 20);
    const refundsPaisa = creditNotes.reduce((sum, c) => sum + c.amountPaisa, 0);
    // cs-09: KPI JSON uses camelCase (Database-Schema.md: 'snake_case in DB,
    // camelCase in API/TS'). CSV/PDF export headers stay snake_case.
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      salesPaisa,
      netSalesPaisa: Math.max(0, salesPaisa - refundsPaisa),
      orders: sales.length,
      avgOrderPaisa: sales.length ? Math.round(salesPaisa / sales.length) : 0,
      refundsPaisa,
      lowStockCount,
      lowStockItems: lowStockItems.map((i) => ({
        sku: i.sku,
        stock: i.stock,
        threshold: i.threshold,
        productName: i.productName
      })),
      paymentMix: mix
    };
  }

  // FR-RPT-002: sales report (JSON; CSV/PDF export via salesExport).
  async sales(tenantId: string, from?: string, to?: string): Promise<SalesReportRow[]> {
    const { rows } = await this.salesData(tenantId, from, to);
    return rows;
  }

  // E13: rows + resolved window for the CSV/PDF exporters (same data the JSON
  // endpoint returns, so row order always matches the JSON contract).
  async salesExport(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ rows: SalesReportRow[]; fromDate: Date; toDate: Date }> {
    return this.salesData(tenantId, from, to);
  }

  // FR-RPT-003 / E9: per-order payment statements for shop reconciliation.
  async statements(tenantId: string, from?: string, to?: string): Promise<StatementRow[]> {
    const { rows } = await this.statementsData(tenantId, from, to);
    return rows;
  }

  // E9: rows + resolved window for the statements CSV/PDF exporters.
  async statementsExport(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ rows: StatementRow[]; fromDate: Date; toDate: Date }> {
    return this.statementsData(tenantId, from, to);
  }

  private async statementsData(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ rows: StatementRow[]; fromDate: Date; toDate: Date }> {
    const { fromDate, toDate } = this.window(from, to);
    const { orders, creditNotes } = await this.orders.report(tenantId, fromDate, toDate);
    const refundsByOrder = new Map<string, number>();
    for (const cn of creditNotes) {
      if (!cn.orderId) continue;
      refundsByOrder.set(cn.orderId, (refundsByOrder.get(cn.orderId) ?? 0) + cn.amountPaisa);
    }
    const rows: StatementRow[] = orders
      .filter((o) => o.status !== 'cancelled')
      .map((o) => {
        const gross = o.totalPaisa;
        const refunds = refundsByOrder.get(o.id) ?? 0;
        const commission = o.commissionPaisa ?? 0;
        return {
          order_number: o.number,
          date: formatPktYmdHm(o.createdAt),
          source: o.source,
          // COD orders carry no payment rows until cash is collected on
          // delivery (codDelivered records that as method 'cash'); report
          // 'cod' as the method while the order is still unpaid.
          payment_method: o.payments[0]?.method ?? (o.codFlag ? 'cod' : ''),
          gross_paisa: gross,
          refunds_paisa: refunds,
          commission_paisa: commission,
          net_paisa: Math.max(0, gross - refunds - commission)
        };
      })
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
    return { rows, fromDate, toDate };
  }

  private async salesData(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ rows: SalesReportRow[]; fromDate: Date; toDate: Date }> {
    const { fromDate, toDate } = this.window(from, to);
    const { orders } = await this.orders.report(tenantId, fromDate, toDate);
    return {
      fromDate,
      toDate,
      rows: orders
        .filter((o) => o.status !== 'cancelled')
        .map((o) => ({
          number: o.number,
          source: o.source,
          status: o.status,
          total_paisa: o.totalPaisa,
          paid_paisa: o.paidPaisa,
          created_at: o.createdAt
        }))
    };
  }

  // Daily sales trend for the dashboard bar chart (zero-filled buckets, PKT UTC+5 aligned).
  async trend(tenantId: string, days = 14): Promise<unknown[]> {
    const safeDays = Math.min(Math.max(Number(days) || 14, 1), 90);
    const to = new Date();
    const from = new Date(to.getTime() - (safeDays - 1) * 24 * 3600 * 1000);
    const { orders, creditNotes } = await this.orders.report(tenantId, new Date(from.getTime() - 24 * 3600 * 1000), to);
    const buckets = new Map<string, { salesPaisa: number; orders: number }>();
    for (let i = safeDays - 1; i >= 0; i--) {
      const d = new Date(to.getTime() - i * 24 * 3600 * 1000);
      buckets.set(toPktDateKey(d), { salesPaisa: 0, orders: 0 });
    }
    for (const o of orders) {
      if (o.status === 'cancelled') continue;
      const key = toPktDateKey(new Date(o.createdAt));
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.salesPaisa += o.totalPaisa;
        bucket.orders += 1;
      }
    }
    for (const cn of creditNotes) {
      const key = toPktDateKey(new Date(cn.createdAt));
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.salesPaisa = Math.max(0, bucket.salesPaisa - cn.amountPaisa);
      }
    }
    return Array.from(buckets.entries()).map(([date, v]) => ({ date, ...v }));
  }

  // E8 / FR-SHP-004: COD reconciliation — delivered COD orders vs collected cash.
  async codReport(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{
    data: {
      order_number: string;
      source: string;
      date: string;
      total_paisa: number;
      collected_paisa: number;
      outstanding_paisa: number;
      status: 'collected' | 'outstanding';
    }[];
    totals: { orders: number; total_paisa: number; collected_paisa: number; outstanding_paisa: number };
  }> {
    const { fromDate, toDate } = this.window(from, to);
    const { orders } = await this.orders.report(tenantId, fromDate, toDate);
    const codOrders = orders.filter((o) => o.codFlag && o.status === 'delivered');
    // rpt-01: the amount actually collected at delivery lives on the
    // shipment row — post-collection refunds decrement orders.paid_paisa,
    // so deriving collected from paidPaisa inflated 'outstanding'.
    const shipmentCollected = new Map<string, number>();
    if (codOrders.length > 0 && this.dataSource) {
      const shipmentRows: { order_id: string; cod: string | number }[] = await withTx(
        this.dataSource,
        async (em: import('typeorm').EntityManager) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
          return em.query(
            `SELECT order_id::text AS order_id, COALESCE(cod_amount_paisa, 0) AS cod
               FROM shipments
              WHERE tenant_id = $1 AND order_id = ANY($2::uuid[])`,
            [tenantId, codOrders.map((o) => o.id)]
          );
        }
      );
      for (const r of shipmentRows) {
        shipmentCollected.set(r.order_id, Number(r.cod));
      }
    }
    const rows = codOrders
      .map((o) => {
        const collected = shipmentCollected.has(o.id)
          ? shipmentCollected.get(o.id)!
          : Math.max(0, Math.min(o.paidPaisa, o.totalPaisa));
        // refunds issued after collection: the collected cash was returned.
        const refunds = Math.max(0, collected - Math.max(0, o.paidPaisa));
        return {
          order_number: o.number,
          source: o.source,
          date: formatPktYmdHm(o.createdAt),
          total_paisa: o.totalPaisa,
          collected_paisa: collected,
          refunds_paisa: refunds,
          outstanding_paisa: Math.max(0, o.totalPaisa - collected),
          status: (collected >= o.totalPaisa ? 'collected' : 'outstanding') as 'collected' | 'outstanding'
        };
      })
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
    const totals = {
      orders: rows.length,
      total_paisa: rows.reduce((s, r) => s + r.total_paisa, 0),
      collected_paisa: rows.reduce((s, r) => s + r.collected_paisa, 0),
      refunds_paisa: rows.reduce((s, r) => s + r.refunds_paisa, 0),
      outstanding_paisa: rows.reduce((s, r) => s + r.outstanding_paisa, 0)
    };
    return { data: rows, totals };
  }
}
