import { Injectable } from '@nestjs/common';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrdersRepository } from '../orders/orders.repository';

@Injectable()
export class ReportsService {
  constructor(private readonly orders: OrdersRepository, private readonly catalog: CatalogRepository) {}

  private window(from?: string, to?: string): { fromDate: Date; toDate: Date } {
    return {
      fromDate: from ? new Date(from) : new Date(new Date().setHours(0, 0, 0, 0)),
      toDate: to ? new Date(to) : new Date()
    };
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
    const lowStockCount = await this.catalog.countLowStock(tenantId);
    const lowStockItems = await this.catalog.listLowStock(tenantId, 20);
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      sales_paisa: salesPaisa,
      orders: sales.length,
      avg_order_paisa: sales.length ? Math.round(salesPaisa / sales.length) : 0,
      refunds_paisa: creditNotes.reduce((sum, c) => sum + c.amountPaisa, 0),
      low_stock_count: lowStockCount,
      low_stock_items: lowStockItems.map((i) => ({
        sku: i.sku,
        stock: i.stock,
        threshold: i.threshold,
        product_name: i.productName
      })),
      payment_mix: mix
    };
  }

  // FR-RPT-002: sales report (JSON for now; CSV/PDF export later).
  async sales(tenantId: string, from?: string, to?: string): Promise<unknown[]> {
    const { fromDate, toDate } = this.window(from, to);
    const { orders } = await this.orders.report(tenantId, fromDate, toDate);
    return orders
      .filter((o) => o.status !== 'cancelled')
      .map((o) => ({
        number: o.number,
        source: o.source,
        status: o.status,
        total_paisa: o.totalPaisa,
        paid_paisa: o.paidPaisa,
        created_at: o.createdAt
      }));
  }
}
