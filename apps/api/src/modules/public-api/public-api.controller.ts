import { Controller, Get, HttpException, Param, Query } from '@nestjs/common';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrdersRepository } from '../orders/orders.repository';
import { requireTenant } from '../../common/tenant/tenant-context';

// Public versioned API (FR-API-001): authenticated with a per-shop API key
// (X-Api-Key); the tenant context comes from the middleware, so RLS applies
// exactly as it does for the internal endpoints.
@Controller('pub/v1')
export class PublicApiController {
  constructor(private readonly catalog: CatalogRepository, private readonly orders: OrdersRepository) {}

  @Get('products')
  async listProducts(@Query('search') search?: string) {
    const ctx = requireTenant();
    return this.catalog.listProducts(ctx.tenantId, { search, status: 'active' });
  }

  @Get('products/:productId')
  async getProduct(@Param('productId') productId: string) {
    const ctx = requireTenant();
    const product = await this.catalog.findProduct(ctx.tenantId, productId);
    if (!product) throw new HttpException('NOT_FOUND', 404);
    return product;
  }

  @Get('orders')
  async listOrders(@Query('status') status?: string) {
    const ctx = requireTenant();
    const result = await this.orders.listOrders(ctx.tenantId, { status });
    return result.data;
  }

  @Get('orders/:orderId')
  async getOrder(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    const order = await this.orders.findOrder(ctx.tenantId, orderId);
    if (!order) throw new HttpException('NOT_FOUND', 404);
    return order;
  }
}
