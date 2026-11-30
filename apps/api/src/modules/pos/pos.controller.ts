import { Body, Controller, Get, Headers, HttpException, Param, Post, Query } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import {
  AddItemDto,
  CheckoutDto,
  CustomerDto,
  DiscountDto,
  OpenCartDto,
  QuoteDto,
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
      dto.payments.map((p) => ({ method: p.method, amountPaisa: p.amountPaisa })),
      dto.customer?.phone,
      idempotencyKey,
      ctx.userId,
      dto.redeem_points ?? 0,
      dto.customer?.name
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

  // mob-10: read-only totals preview for the mobile dead-letter Modify Items
  // flow — same tax/discount math as checkout with no cart, stock or PIN
  // side effects (stock and elevation stay enforced at checkout).
  @Post('quote')
  quote(@Body() dto: QuoteDto) {
    const ctx = requireTenant();
    return this.pos.quote(ctx.tenantId, dto.items.map((i) => ({ variantId: i.variantId, qty: i.qty })), dto.discount);
  }

  // F-007 / F-033 / F-038: Read-only idempotency probe for timed-out POS sales.
  @Get('checkout/idempotency/:key')
  async checkoutIdempotencyStatus(@Param('key') key: string) {
    const ctx = requireTenant();
    return this.pos.getCheckoutIdempotencyStatus(ctx.tenantId, key);
  }

  // cs-01: staff-readable tenant tax classes so POS clients render the same
  // totals/change the server records (same rows checkout tax math uses). An
  // empty list keeps the shared DEFAULT_TAX_CLASSES fallback on the clients.
  @Get('tax-classes')
  async taxClasses() {
    const ctx = requireTenant();
    const classes = await this.pos.getTenantTaxClasses(ctx.tenantId);
    return { tax_classes: Array.isArray(classes) ? classes : [] };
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
  async zReport(@Query('from') from?: string, @Query('to') to?: string, @Query('staff_id') staffId?: string) {
    const ctx = requireTenant();
    // SYS-SEC-001: revenue aggregates are a money-sensitive read. Owner,
    // manager and platform admin may query shop-wide or any staff member;
    // staff may only query shop-wide (no staff_id) or their OWN id — a staff
    // member must not read another person's per-staff totals.
    if (ctx.role !== 'owner' && ctx.role !== 'manager' && ctx.role !== 'admin') {
      if (staffId && staffId !== ctx.userId) {
        throw new HttpException(
          { code: 'OWNER_REQUIRED', message: 'Owner or manager role required to read another staff member\'s Z-report' },
          403
        );
      }
    }
    const result = await this.pos.zReport(ctx.tenantId, from, to, staffId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'pos.z_report',
      resource: 'pos/z-report',
      after: { from: from ?? null, to: to ?? null, staff_id: staffId ?? null }
    });
    return result;
  }
}
