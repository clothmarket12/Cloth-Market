import { Body, Controller, Get, Headers, HttpException, Param, Patch, Post, Query } from '@nestjs/common';
import { ShippingRepository } from '../shipping/shipping.repository';
import { ReturnByTokenCreateDto, ReturnCreateDto, StorefrontAddressesDto, StorefrontCheckoutDto, StorefrontDisputeDto, StorefrontOtpRequestDto, StorefrontOtpVerifyDto, StorefrontProfileDto, StorefrontReportDto } from './dto/storefront.dto';
import { StorefrontService } from './storefront.service';

// Public routes (no tenant middleware; tenant resolves from the slug).
@Controller()
export class StorefrontController {
  constructor(
    private readonly storefront: StorefrontService,
    private readonly shipping: ShippingRepository
  ) {}

  @Get('s/:slug')
  async shop(@Param('slug') slug: string) {
    return this.storefront.shopInfo(slug);
  }

  // Public delivery zones (FR-SHP-001): the checkout needs the tenant's
  // zones without tenant auth — resolved from the slug like the rest of /s/*.
  @Get('s/:slug/zones')
  async zones(@Param('slug') slug: string) {
    const tenantId = await this.storefront.resolveShopTenantId(slug);
    return this.shipping.listZones(tenantId);
  }

  @Get('s/:slug/products')
  products(
    @Param('slug') slug: string,
    @Query('search') search?: string,
    @Query('q') q?: string,
    @Query('category') category?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    return this.storefront.products(slug, { search: search ?? q, category, page, page_size: pageSize });
  }

  @Get('s/:slug/products/:productId')
  product(@Param('slug') slug: string, @Param('productId') productId: string) {
    return this.storefront.product(slug, productId);
  }

  @Post('s/:slug/checkout')
  checkout(
    @Param('slug') slug: string,
    @Body() dto: StorefrontCheckoutDto,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('authorization') authorization?: string
  ) {
    return this.storefront.checkout(
      slug,
      {
        customer: dto.customer,
        payment: dto.payment,
        gatewayRef: dto.gateway_ref,
        items: dto.items.map((i) => ({ variantId: i.variantId, qty: i.qty })),
        zoneId: dto.zone_id,
        redeemPoints: dto.redeem_points ?? 0,
        authorization
      },
      idempotencyKey
    );
  }

  // F-035-TOKEN: tracking by unguessable per-order token (no phone/number in URL).
  @Get('track/by-token/:token')
  trackByToken(@Param('token') token: string) {
    return this.storefront.trackByToken(token);
  }

  @Get('track/:orderNumber')
  track(
    @Param('orderNumber') orderNumber: string,
    @Query('phone') phone?: string,
    @Query('slug') slug?: string
  ) {
    return this.storefront.track(orderNumber, phone, slug);
  }

  // FR-STF-006: customer account session (OTP) + authenticated profile view.
  @Post('storefront/otp/request')
  requestCustomerOtp(@Body() dto: StorefrontOtpRequestDto) {
    return this.storefront.customerOtpRequest(dto.slug, dto.phone);
  }

  @Post('storefront/otp/verify')
  verifyCustomerOtp(@Body() dto: StorefrontOtpVerifyDto) {
    return this.storefront.customerOtpVerify(dto.slug, dto.phone, dto.code);
  }

  @Get('storefront/me')
  customerMe(@Headers('authorization') authorization?: string) {
    return this.storefront.customerMe(authorization);
  }

  // FR-STF-006: customer address book.
  @Patch('storefront/me/addresses')
  patchAddresses(@Body() dto: StorefrontAddressesDto, @Headers('authorization') authorization?: string) {
    return this.storefront.customerPatchAddresses(authorization, dto.addresses);
  }

  // cus-01 / FR-CRM-001: customer contact capture (email + city).
  @Patch('storefront/me/profile')
  patchProfile(@Body() dto: StorefrontProfileDto, @Headers('authorization') authorization?: string) {
    return this.storefront.customerPatchProfile(authorization, dto);
  }

  // FR-ORD-008: public return request from the tracking page.
  @Post('returns')
  createReturn(@Body() dto: ReturnCreateDto) {
    return this.storefront.createReturn({
      orderNumber: dto.order_number,
      phone: dto.phone,
      orderItemId: dto.order_item_id,
      qty: dto.qty,
      reason: dto.reason,
      slug: dto.slug
    });
  }

  // cms-002: token-scoped return request for /track?t= links (no phone collected).
  @Post('returns/by-token/:token')
  createReturnByToken(@Param('token') token: string, @Body() dto: ReturnByTokenCreateDto) {
    return this.storefront.createReturnByToken(token, {
      orderItemId: dto.order_item_id,
      qty: dto.qty,
      reason: dto.reason
    });
  }

  // E14 (CM-076): customer order dispute. Public: identity comes from a
  // customer session token when present, otherwise from the optional phone.
  @Post('storefront/disputes')
  createDispute(@Body() dto: StorefrontDisputeDto, @Headers('authorization') authorization?: string) {
    return this.storefront.createDispute(
      { orderNumber: dto.order_number, reason: dto.reason, phone: dto.phone, slug: dto.slug },
      authorization
    );
  }

  // E14 (CM-077): public content report (shop or product), anonymous allowed.
  @Post('storefront/reports')
  createReport(@Body() dto: StorefrontReportDto, @Headers('authorization') authorization?: string) {
    return this.storefront.createContentReport(
      { targetType: dto.target_type, targetId: dto.target_id, reason: dto.reason },
      authorization
    );
  }
}
