import { IsOptional, IsString } from 'class-validator';

// SYS-API-005: GET /customers binds a whitelisted query DTO so the documented
// params (q/page/page_size/archived) and the controller agree, and any
// undocumented param is rejected under FORBID_NON_WHITELISTED instead of being
// silently ignored.
export class CustomersListQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  page_size?: string;

  // '1' includes soft-archived customers; anything else keeps the default
  // (non-archived) view. Kept as a string to match the dashboard contract.
  @IsOptional()
  @IsString()
  archived?: string;
}
