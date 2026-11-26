import { Body, Controller, Get, Headers, HttpException, Param, Post, Query } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import {
  AddItemDto,
  CheckoutDto,
  CustomerDto,
  DiscountDto,
  OpenCartDto,
  ReturnDto,
  SingleCheckoutDto
} from './dto/pos.dto';
import { PosService } from './pos.service';

@Controller('pos')
export class PosController {
  constructor(private readonly pos: PosService, private readonly audit: AuditService) {}

  @Post('carts')
  open(@Body() dto: OpenCartDto) {
    const ctx = requireTenant();
    return this.pos.openCart(ctx.tenantId, dto.device_id, ctx.userId);
  }

  @Post('carts/:cartId/items')
  async add(@Param('cartId') cartId: string, @Body() dto: AddItemDto) {
    const ctx = requireTenant();
    const cart = await this.pos.addItem(ctx.tenantId, cartId, { barcode: dto.barcode, sku: dto.sku, variantId: dto.variantId }, dto.qty);
    return cart;
  }

  @Post('carts/:cartId/discount')
  discount(
    @Param('cartId') cartId: string,
    @Body() dto: DiscountDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    return this.pos.applyDiscount(ctx.tenantId, cartId, dto.type, dto.value, dto.reason, elevationToken);
  }

  @Post('carts/:cartId/customer')
  customer(@Param('cartId') cartId: string, @Body() dto: CustomerDto) {
    const ctx = requireTenant();
    return this.pos.attachCustomer(ctx.tenantId, cartId, dto.phone);
  }

  @Post('carts/:cartId/hold')
  hold(@Param('cartId') cartId: string) {
    const ctx = requireTenant();
    return this.pos.hold(ctx.tenantId, cartId);
  }

  @Post('carts/:cartId/resume')
  resume(@Param('cartId') cartId: string) {
    const ctx = requireTenant();
    return this.pos.resume(ctx.tenantId, cartId);
  }

  @Post('carts/:cartId/checkout')
  async checkout(
    @Param('cartId') cartId: string,
    @Body() dto: CheckoutDto,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    const ctx = requireTenant();
    const response = await this.pos.checkout(
      ctx.tenantId,
      cartId,
      dto.payments.map((p) => ({ method: p.method, amountPaisa: p.amountPaisa, gatewayRef: p.gatewayRef })),
      dto.customer?.phone,
      idempotencyKey,
      ctx.userId,
      dto.redeem_points ?? 0
    );
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'sale.completed',
      resource: 'cart/' + cartId
    });
    return response;
  }

  // F-007 / F-033 / F-038: Atomic single-call POS checkout with pre-mutation idempotency check.
  @Post('checkout')
  async checkoutDirect(
    @Body() dto: SingleCheckoutDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    const response = await this.pos.checkoutDirect(
      ctx.tenantId,
      dto,
      idempotencyKey,
      elevationToken,
      ctx.userId
    );
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'sale.completed',
      resource: 'pos/checkout'
    });
    return response;
  }

  // F-007 / F-033 / F-038: Read-only idempotency probe for timed-out POS sales.
  @Get('checkout/idempotency/:key')
  async checkoutIdempotencyStatus(@Param('key') key: string) {
    const ctx = requireTenant();
    return this.pos.getCheckoutIdempotencyStatus(ctx.tenantId, key);
  }

  @Post('returns')
  async returns(
    @Body() dto: ReturnDto,
    @Headers('x-elevation-token') elevationToken?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    const ctx = requireTenant();
    const result = await this.pos.returnItems(
      ctx.tenantId,
      dto.invoiceId,
      dto.items.map((i) => ({ variantId: i.variantId, qty: i.qty, reason: i.reason })),
      dto.refundMethod,
      ctx.userId,
      elevationToken,
      idempotencyKey
    );
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'pos.return',
      resource: 'invoice/' + dto.invoiceId,
      reason: 'pos return'
    });
    return result;
  }

  @Get('z-report')
  zReport(@Query('from') from?: string, @Query('to') to?: string, @Query('staff_id') staffId?: string) {
    const ctx = requireTenant();
    return this.pos.zReport(ctx.tenantId, from, to, staffId);
  }
}
