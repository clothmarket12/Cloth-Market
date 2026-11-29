import { Transform, Type } from 'class-transformer';
import { PHONE_PATTERN } from '@clothmarket/shared';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested
} from 'class-validator';

export class StorefrontCustomerDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  // cs-07: mirror the storefront checkout UI (required input, submit disabled
  // below 3 chars) so API clients cannot create address-less COD orders.
  // The transform trims so whitespace-only addresses fail MinLength too.
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3, { message: 'address must be at least 3 characters' })
  address!: string;
}

export class StorefrontItemDto {
  @IsUUID()
  variantId!: string;

  @IsInt()
  @Min(1)
  qty!: number;
}

// cms-012 (4.24): stateless cart quote — same pricing path as checkout.
export class StorefrontCartQuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StorefrontItemDto)
  items!: StorefrontItemDto[];

  @IsOptional()
  @IsString()
  zone_id?: string;
}

export class StorefrontCheckoutDto {
  @ValidateNested()
  @Type(() => StorefrontCustomerDto)
  customer!: StorefrontCustomerDto;

  @IsOptional()
  @IsString()
  zone_id?: string;

  // cs-11: prepaid removed from the contract — no storefront UI sends it and
  // no live gateway exists (FR-PAY-001, SRS open question #2).
  @IsIn(['cod'])
  payment!: 'cod';

  // loy-04: loyalty points redeemed as an order discount (FR-CRM-005),
  // mirroring pos.dto.ts CheckoutDto.redeem_points. The service validates the
  // balance (409 INSUFFICIENT_POINTS) and caps at ceil(total / PAISA_PER_POINT).
  @IsOptional()
  @IsInt()
  @Min(0)
  redeem_points?: number;

  // cms-012 (4.24): expected pre-loyalty grand total from /cart/quote. A live
  // price/shipping change since the quote rejects with 409 PRICE_CHANGED
  // carrying a fresh quote instead of silently charging a different total.
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_total_paisa?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StorefrontItemDto)
  items!: StorefrontItemDto[];
}

// FR-ORD-008: customer return request from the public tracking page.
export class ReturnCreateDto {
  @IsString()
  @IsNotEmpty()
  order_number!: string;

  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsUUID()
  order_item_id!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsString()
  @IsNotEmpty()
  reason!: string;

  @IsOptional()
  @IsString()
  slug?: string;
}

// cms-002: token-scoped return request — the /track?t= flow has no phone;
// the unguessable tracking token in the URL path identifies the order.
export class ReturnByTokenCreateDto {
  @IsUUID()
  order_item_id!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsString()
  @IsNotEmpty()
  reason!: string;
}

// FR-STF-006: storefront customer account — OTP session scoped to a shop slug.
export class StorefrontOtpRequestDto {
  @IsString()
  @IsNotEmpty()
  slug!: string;

  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;
}

export class StorefrontOtpVerifyDto {
  @IsString()
  @IsNotEmpty()
  slug!: string;

  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

// FR-STF-006: customer address book (replace the saved address list).
export class StorefrontAddressesDto {
  @IsArray()
  @IsString({ each: true })
  addresses!: string[];
}

// cus-01 / FR-CRM-001: contact capture. null clears a field.
export class StorefrontProfileDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;
}

// E14 (CM-076): customer order dispute. The order is validated by number +
// caller phone like tracking/returns; the phone may come from a customer
// session (Authorization header) or, for guest flows, from the body.
export class StorefrontDisputeDto {
  @IsString()
  @IsNotEmpty()
  order_number!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  @IsOptional()
  @IsString()
  slug?: string;
}

// APIDB-004: GET /s/:slug/products binds a whitelisted query DTO so the
// retired size/color/price_min/price_max params are rejected under
// FORBID_NON_WHITELISTED instead of silently returning unfiltered data.
// Note: 'search' is NOT whitelisted — no client sends it (the storefront
// sends q; the controller maps q into the search filter), so ?search= is
// rejected in CI and stripped in prod.
export class StorefrontProductsQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  page_size?: string;
}

// PERF-009 (4.9) + PERF-022 (4.16): marketplace search binds this whitelisted
// DTO. Keyset pagination (before + before_id) replaces the offset `page`
// param (no client sends page>1); max_price is a server-side SQL predicate.
export class MarketplaceSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  // PERF-022: integer paisa cap, applied in SQL before pagination. The
  // /^\d+$/ guard gives a clean 400 for floats instead of a SQL 22P02.
  @IsOptional()
  @Matches(/^\d+$/)
  @MaxLength(19)
  max_price?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page_size?: number;

  @IsOptional()
  @IsISO8601()
  before?: string;

  @IsOptional()
  @IsUUID()
  before_id?: string;
}

// E14 (CM-077): public content report for a shop or product.
export class StorefrontReportDto {
  @IsIn(['shop', 'product'])
  target_type!: 'shop' | 'product';

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  target_id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}
