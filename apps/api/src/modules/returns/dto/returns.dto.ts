import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

// FR-ORD-008: shop-side resolution of a customer return request.
export class ApproveReturnDto {
  @IsOptional()
  @IsBoolean()
  restock?: boolean;

  @IsOptional()
  @IsIn(['refund', 'replace'])
  resolution?: 'refund' | 'replace';
}

export class RejectReturnDto {
  @IsOptional()
  @IsString()
  note?: string;
}
