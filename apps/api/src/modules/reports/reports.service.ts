import { HttpException, Injectable } from '@nestjs/common';
import { getPktDayRange, toPktDateKey } from '@clothmarket/shared';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrdersRepository } from '../orders/orders.repository';
import {
  csvLines,
  exportRowCap,
  formatPktYmdHm,
  mapAsync,
  salesCsvLines,
  statementsCsvLines
} from './sales-export';
import type { ExportColumn, SalesReportRow, StatementRow } from './sales-export';

// E8 COD CSV columns (deliberately excluding refunds_paisa — the wire layout
// the dashboard exports; scripts/e2e.ts asserts this byte shape).
const COD_COLUMNS: ExportColumn[] = [
  { key: 'order_number', label: 'order_number' },
  { key: 'source', label: 'source' },
  { key: 'date', label: 'date' },
  { key: 'total_paisa', label: 'total_paisa' },
  { key: 'collected_paisa', label: 'collected_paisa' },
  // SYS4-XSYS-004: refunds are part of the wire layout so the CSV
  // reconciles with the JSON/dashboard net-collected figure.
  { key: 'refunds_paisa', label: 'refunds_paisa' },
  { key: 'outstanding_paisa', label: 'outstanding_paisa' },
  { key: 'status', label: 'status' }
];

interface CodDataRow {
  order_number: string;
  source: string;
  date: string;
  total_paisa: number;
  collected_paisa: number;
  refunds_paisa: number;
  outstanding_paisa: number;
  status: 'collected' | 'outstanding';
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly catalog: CatalogRepository
  ) {}

  private window(from?: string, to?: string): { fromDate: Date; toDate: Date } {
    // F-050: Default 'Today' window aligns to PKT (UTC+05:00) day boundaries instead of server-local TZ.
    const pktToday = getPktDayRange();
    // SYS3-API-005: explicit bare YYYY-MM-DD dates expand through the same
    // PKT-aware helper listOrders uses (getPktDayRange), so /reports/* and
    // /orders agree on the same logical day. Previously explicit dates parsed
    // as UTC midnight, shifting the window -5h relative to /orders.
    let fromDate: Date;
    let toDate: Date;
    try {
      fromDate = from ? getPktDayRange(from, from).fromDate : pktToday.fromDate;
      toDate = to ? getPktDayRange(to, to).toDate : new Date();
    } catch {
      throw new HttpException({ code: 'INVALID_DATE_RANGE', message: 'Invalid from/to date parameters' }, 400);
    }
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

  // PERF-003/PERF-002: every report path (JSON, CSV, PDF) is hard-bounded
  // BEFORE any row materialization — the count query is index-bounded, and
  // rows are only fetched under the cap, so a busy shop's 366-day JSON request
  // answers 400 REPORT_TOO_LARGE instead of materializing tens of thousands of
  // rows in one response.
  private async assertWithinExportCap(tenantId: string, fromDate: Date, toDate: Date): Promise<void> {
    const count = await this.orders.countSalesOrders(tenantId, fromDate, toDate);
    const cap = exportRowCap();
    if (count > cap) {
      throw new HttpException(
        { code: 'REPORT_TOO_LARGE', message: `Report has ${count} rows; the export limit is ${cap}. Narrow the date range.` },
        400
      );
    }
  }

  // FR-RPT-001: dashboard KPIs.
  // rpt-03 (6.43): refunds are periodized by the credit note's ISSUE period
  // (created_at), not the source sale's period — an operational cash-flow
  // view: an in-window refund of an older sale reduces this window's
  // netSalesPaisa, and a refund issued after the window ends does not touch
  // it. salesTrend buckets credit notes by c.created_at with the same rule.
  async kpis(tenantId: string, from?: string, to?: string): Promise<unknown> {
    const { fromDate, toDate } = this.window(from, to);
    // PERF-003: aggregates come from SQL; only the per-method rows cross the
    // wire. Netting keeps the P4-M01 JS rules over at most ~4 method rows.
    const agg = await this.orders.salesAggregates(tenantId, fromDate, toDate);
    const mix: Record<string, number> = {};
    for (const m of agg.paymentMix) mix[m.method] = m.amountPaisa;
    for (const r of agg.refundsByMethod) {
      if (mix[r.method] !== undefined) mix[r.method] = Math.max(0, mix[r.method] - r.amountPaisa);
    }
    const lowStockCount = await this.catalog.countLowStock(tenantId);
    const lowStockItems = await this.catalog.listLowStock(tenantId, 20);
    const salesPaisa = agg.salesPaisa;
    const refundsPaisa = agg.refundsPaisa;
    // cs-09: KPI JSON uses camelCase (Database-Schema.md: 'snake_case in DB,
    // camelCase in API/TS'). CSV/PDF export headers stay snake_case.
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      salesPaisa,
      netSalesPaisa: Math.max(0, salesPaisa - refundsPaisa),
      orders: agg.orders,
      avgOrderPaisa: agg.orders ? Math.round(salesPaisa / agg.orders) : 0,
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
    // salesData applies the row cap itself (PERF-002), so the cap is not
    // double-counted here.
    return this.salesData(tenantId, from, to);
  }

  // PERF-003/PERF-020: streaming CSV entry point. Cap first (count query),
  // then stream rows one page at a time — no full materialization.
  async salesCsvStream(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ lines: AsyncIterable<string>; fromDate: Date; toDate: Date }> {
    const { fromDate, toDate } = this.window(from, to);
    await this.assertWithinExportCap(tenantId, fromDate, toDate);
    return {
      lines: salesCsvLines(
        mapAsync(this.orders.streamSalesRows(tenantId, fromDate, toDate), (r) => ({
          number: r.number,
          source: r.source,
          status: r.status,
          total_paisa: r.totalPaisa,
          paid_paisa: r.paidPaisa,
          created_at: r.createdAt
        }))
      ),
      fromDate,
      toDate
    };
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
    // statementsData applies the row cap itself (PERF-002).
    return this.statementsData(tenantId, from, to);
  }

  // PERF-003/PERF-020: streaming statements CSV (same mapping + computed net
  // as statementsData, streamed page by page).
  async statementsCsvStream(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ lines: AsyncIterable<string>; fromDate: Date; toDate: Date }> {
    const { fromDate, toDate } = this.window(from, to);
    await this.assertWithinExportCap(tenantId, fromDate, toDate);
    return {
      lines: statementsCsvLines(
        mapAsync(this.orders.streamStatementSourceRows(tenantId, fromDate, toDate), (r) => ({
          order_number: r.number,
          date: formatPktYmdHm(r.createdAt),
          source: r.source,
          payment_method: r.method,
          gross_paisa: r.grossPaisa,
          refunds_paisa: r.refundsPaisa,
          commission_paisa: r.commissionPaisa,
          net_paisa: Math.max(0, r.grossPaisa - r.refundsPaisa - r.commissionPaisa)
        }))
      ),
      fromDate,
      toDate
    };
  }

  private async statementsData(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ rows: StatementRow[]; fromDate: Date; toDate: Date }> {
    const { fromDate, toDate } = this.window(from, to);
    // PERF-002: cap the JSON row list like the exporters. PERF-003: reportSummary
    // projects scalars in SQL (no items/payments hydration).
    await this.assertWithinExportCap(tenantId, fromDate, toDate);
    const { orders, creditNotes } = await this.orders.reportSummary(tenantId, fromDate, toDate);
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
          payment_method: o.paymentMethod ?? (o.codFlag ? 'cod' : ''),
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
    // PERF-002: cap the JSON row list like the exporters. PERF-003: reportSummary
    // projects scalars in SQL (no items/payments hydration).
    await this.assertWithinExportCap(tenantId, fromDate, toDate);
    const { orders } = await this.orders.reportSummary(tenantId, fromDate, toDate);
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
    // PERF-003: SQL-side day buckets. The extra UTC day covers the PKT shift
    // (unchanged from the old report() window).
    const points = await this.orders.salesTrend(
      tenantId,
      new Date(from.getTime() - 24 * 3600 * 1000),
      to
    );
    const buckets = new Map<string, { salesPaisa: number; orders: number; refundsPaisa: number }>();
    for (let i = safeDays - 1; i >= 0; i--) {
      const d = new Date(to.getTime() - i * 24 * 3600 * 1000);
      buckets.set(toPktDateKey(d), { salesPaisa: 0, orders: 0, refundsPaisa: 0 });
    }
    for (const p of points) {
      const bucket = buckets.get(p.date);
      if (bucket) {
        bucket.salesPaisa += p.salesPaisa;
        bucket.orders += p.orders;
        bucket.refundsPaisa += p.refundsPaisa;
      }
    }
    // One end-of-day floor is equivalent to the old sequential per-note
    // flooring (each subtraction is non-negative, so the running value never
    // rises between floors).
    return Array.from(buckets.entries()).map(([date, v]) => ({
      date,
      salesPaisa: Math.max(0, v.salesPaisa - v.refundsPaisa),
      orders: v.orders
    }));
  }

  // E8 / FR-SHP-004: COD reconciliation — delivered COD orders vs collected cash.
  // PERF-003: rows + totals come from SQL aggregates (shipments collected
  // subquery, per-row GREATEST for refunds/outstanding) — no order/payment
  // materialization. PERF-002: the JSON and CSV paths are both row-capped.
  async codReport(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{
    data: CodDataRow[];
    totals: {
      orders: number;
      total_paisa: number;
      collected_paisa: number;
      refunds_paisa: number;
      outstanding_paisa: number;
    };
  }> {
    const { data, totals } = await this.codData(tenantId, from, to);
    return {
      data,
      // SYS4-XSYS-004: surface the refunds dimension in the JSON totals so the
      // reconciliation is refund-aware (net collected = collected - refunds)
      // instead of returning a per-row field nothing totals. The CSV wire
      // layout stays collection-vs-delivery (documented in COD_COLUMNS); the
      // dashboard rendering of the refunded column is in the web-dashboard area.
      totals: {
        orders: totals.orders,
        total_paisa: totals.totalPaisa,
        collected_paisa: totals.collectedPaisa,
        refunds_paisa: totals.refundsPaisa,
        outstanding_paisa: totals.outstandingPaisa
      }
    };
  }

  private async codData(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{
    data: CodDataRow[];
    totals: { orders: number; totalPaisa: number; collectedPaisa: number; refundsPaisa: number; outstandingPaisa: number };
  }> {
    const { fromDate, toDate } = this.window(from, to);
    // PERF-002: the JSON COD path is now bounded like the CSV export.
    await this.assertWithinExportCap(tenantId, fromDate, toDate);
    const { rows: cod, totals } = await this.orders.codRows(tenantId, fromDate, toDate);
    const data = cod
      .map((o) => {
        const collected = o.collectedPaisa;
        // refunds issued after collection: the collected cash was returned.
        const refunds = Math.max(0, collected - Math.max(0, o.paidPaisa));
        // SYS4-XSYS-004: status reflects NET collected (collected minus
        // refunds) — a delivered-then-fully-refunded order is outstanding,
        // never 'Collected' with the refund unaccounted.
        const netCollected = collected - refunds;
        return {
          order_number: o.number,
          source: o.source,
          date: formatPktYmdHm(o.createdAt),
          total_paisa: o.totalPaisa,
          collected_paisa: collected,
          refunds_paisa: refunds,
          outstanding_paisa: Math.max(0, o.totalPaisa - netCollected),
          status: (netCollected >= o.totalPaisa ? 'collected' : 'outstanding') as 'collected' | 'outstanding'
        };
      })
      // keep the existing sort for byte-identical JSON
      .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
    return { data, totals };
  }

  // PERF-003/PERF-020: COD CSV stream. PERF-002: codData already applies the
  // pre-query row cap (shared with the JSON path); the post-query length check
  // below stays as a defensive backstop.
  async codCsvStream(
    tenantId: string,
    from?: string,
    to?: string
  ): Promise<{ lines: AsyncIterable<string> }> {
    const { data, totals } = await this.codData(tenantId, from, to);
    const cap = exportRowCap();
    if (data.length > cap) {
      throw new HttpException(
        { code: 'REPORT_TOO_LARGE', message: `Report has ${data.length} rows; the export limit is ${cap}. Narrow the date range.` },
        400
      );
    }
    return {
      lines: (async function* () {
        yield* csvLines(COD_COLUMNS, data);
        yield `TOTALS,,,${totals.totalPaisa},${totals.collectedPaisa},${totals.refundsPaisa},${totals.outstandingPaisa},\r\n`;
      })()
    };
  }
}
