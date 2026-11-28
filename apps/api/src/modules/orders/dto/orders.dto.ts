import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export const ORDER_LIST_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'returned'
] as const;

export class OrderStatusDto {
  @IsIn(ORDER_LIST_STATUSES)
  to!: string;

  @IsOptional()
  @IsString()
  tracking_no?: string;

  @IsOptional()
  @IsString()
  reason?: string;
}

// APIDB-004: GET /orders binds a whitelisted query DTO so undocumented params
// (e.g. the retired 'source') are rejected under FORBID_NON_WHITELISTED and
// stripped otherwise, instead of silently returning unfiltered data. Note:
// invalid or empty ?status= now 400s (VALIDATION_ERROR) in prod too — no
// client sends an empty status (both UIs guard with non-empty checks).
export class OrdersListQueryDto {
  @IsOptional()
  @IsIn(ORDER_LIST_STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  q?: string;

  // dash-10: the controller keeps its round-trip YYYY-MM-DD + ordering checks
  // for from/to; the DTO only whitelists the names.
  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;

  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  page_size?: string;
}

export class VoidInvoiceDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
