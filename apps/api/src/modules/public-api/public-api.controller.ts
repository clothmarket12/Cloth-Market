import { Controller, Get, HttpException, Param, Query } from '@nestjs/common';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrdersRepository } from '../orders/orders.repository';
import { requireTenant, TenantContext } from '../../common/tenant/tenant-context';

// Public versioned API (FR-API-001 / F-026): authenticated with a per-shop API key
// (X-Api-Key); the tenant context comes from the middleware, so RLS applies
// exactly as it does for the internal endpoints.
@Controller('pub/v1')
export class PublicApiController {
  constructor(private readonly catalog: CatalogRepository, private readonly orders: OrdersRepository) {}

  private requireScope(ctx: TenantContext, requiredScope: string): void {
    if (Array.isArray(ctx.scopes) && ctx.scopes.length > 0) {
      if (!ctx.scopes.includes(requiredScope) && !ctx.scopes.includes('*')) {
        throw new HttpException(
          { code: 'API_KEY_SCOPE_FORBIDDEN', message: `API key lacks required scope: ${requiredScope}` },
          403
        );
      }
    }
  }

  @Get('products')
  async listProducts(
    @Query('search') search?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    this.requireScope(ctx, 'products:read');
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.catalog.listProducts(ctx.tenantId, {
      search: search ?? q,
      status: 'active',
      page: p,
      pageSize: size
    });
    return {
      data: result.data,
      total: result.total,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  @Get('products/:productId')
  async getProduct(@Param('productId') productId: string) {
    const ctx = requireTenant();
    this.requireScope(ctx, 'products:read');
    const product = await this.catalog.findProduct(ctx.tenantId, productId);
    if (!product || product.status !== 'active') throw new HttpException('NOT_FOUND', 404);
    return product;
  }

  private redactOrder<
    T extends {
      timeline?: { status: string; at: string; by?: string }[];
      customerSnapshot?: { name?: string; phone?: string; address?: string };
    }
  >(order: T, allowPii = false): T {
    const snap = order.customerSnapshot ?? {};
    const maskedPhone =
      snap.phone && snap.phone.length >= 4
        ? '*'.repeat(Math.max(0, snap.phone.length - 4)) + snap.phone.slice(-4)
        : undefined;
    return {
      ...order,
      customerSnapshot: allowPii
        ? snap
        : {
            ...(snap.name ? { name: snap.name } : {}),
            ...(maskedPhone ? { phone: maskedPhone } : {})
          },
      timeline: (order.timeline ?? []).map((t) => ({ status: t.status, at: t.at }))
    };
  }

  @Get('orders')
  async listOrders(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    this.requireScope(ctx, 'orders:read');
    const allowPii = Boolean(ctx.scopes?.includes('orders:pii') || ctx.scopes?.includes('*'));
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.orders.listOrders(ctx.tenantId, { status, page: p, pageSize: size });
    // APIDB-010: same {data, total, meta} envelope as /pub/v1/products so
    // integrators can page with one shape (the bare array was undocumented
    // until Phase 2 L7 — fixing in place before any consumer exists).
    return {
      data: result.data.map((o) => this.redactOrder(o, allowPii)),
      total: result.total,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  @Get('orders/:orderId')
  async getOrder(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    this.requireScope(ctx, 'orders:read');
    const allowPii = Boolean(ctx.scopes?.includes('orders:pii') || ctx.scopes?.includes('*'));
    const order = await this.orders.findOrder(ctx.tenantId, orderId);
    if (!order) throw new HttpException('NOT_FOUND', 404);
    return this.redactOrder(order, allowPii);
  }
}
