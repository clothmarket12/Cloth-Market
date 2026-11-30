import { IsOptional, IsString } from 'class-validator';

// SYS-API-007: /reports/sales, /reports/statements and /reports/cod whitelist
// from/to/format. The format VALUE is validated in the controller (its enum
// differs per endpoint: cod has no pdf), so the DTO only whitelists the names —
// keeping the documented params and the controller in lockstep.
export class ReportsExportQueryDto {
  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;

  @IsOptional()
  @IsString()
  format?: string;
}

// SYS-API-006: the trend window is a trailing day count (documented as `days`),
// not from/to; this DTO makes that the only accepted query param.
export class SalesTrendQueryDto {
  @IsOptional()
  @IsString()
  days?: string;
}
