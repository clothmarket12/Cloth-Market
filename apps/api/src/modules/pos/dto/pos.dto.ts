import { Type } from 'class-transformer';
import { PHONE_PATTERN } from '@clothmarket/shared';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested
} from 'class-validator';

export class OpenCartDto {
  @IsString()
  @IsNotEmpty()
  device_id!: string;
}

export class AddItemDto {
  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  sku?: string;

  @IsOptional()
  @IsUUID()
  variantId?: string;

  @IsInt()
  @Min(1)
  qty!: number;
}

export class DiscountDto {
  @IsIn(['percent', 'amount'])
  type!: 'percent' | 'amount';

  @IsInt()
  @Min(0)
  value!: number;

  @IsOptional()
  @IsString()
  reason?: string;
}

// SYS-API-011: the checkout customer object is a validated DTO, not a
// passthrough. Both checkout paths use it so a numeric/object/array phone or
// an unknown nested key is rejected at the boundary under FORBID_NON_WHITELISTED,
// matching CustomerDto's PHONE_PATTERN gate. `name` is documented and now
// persisted into the customer snapshot.
export class CheckoutCustomerDto {
  @IsOptional()
  @IsString()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

export class CustomerDto {
  @IsString()
  @IsNotEmpty()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;
}

export class PaymentLineDto {
  // cs-11: only cash is accepted until a client implements card/e-wallet
  // checkout (FR-PAY-001, SRS open question #2). Non-cash values remain
  // reserved in the DB enum (001_initial_schema.sql) only.
  @IsIn(['cash'])
  method!: 'cash';

  @IsInt()
  @Min(0)
  amountPaisa!: number;
}

export class CheckoutDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => CheckoutCustomerDto)
  customer?: CheckoutCustomerDto;

  // P2 loyalty: points redeemed as an order discount (FR-CRM-005).
  @IsOptional()
  @IsInt()
  @Min(0)
  redeem_points?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PaymentLineDto)
  payments!: PaymentLineDto[];
}

export class SingleCheckoutDto {
  @IsOptional()
  @IsString()
  device_id?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AddItemDto)
  items!: AddItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CheckoutCustomerDto)
  customer?: CheckoutCustomerDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  redeem_points?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PaymentLineDto)
  payments!: PaymentLineDto[];
}

export class ReturnItemDto {
  @IsUUID()
  variantId!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class ReturnDto {
  @IsString()
  @IsNotEmpty()
  invoiceId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReturnItemDto)
  items!: ReturnItemDto[];

  @IsIn(['cash', 'original'])
  refundMethod!: 'cash' | 'original';
}

// mob-10: stateless totals preview for the mobile dead-letter Modify Items
// flow. No cart, stock, PIN or persistence side effects.
export class QuoteItemDto {
  @IsUUID()
  variantId!: string;

  @IsInt()
  @Min(1)
  qty!: number;
}

export class QuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => QuoteItemDto)
  items!: QuoteItemDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  discount?: DiscountDto;
}
