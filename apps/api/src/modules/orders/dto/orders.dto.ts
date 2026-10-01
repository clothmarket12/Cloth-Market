import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class OrderStatusDto {
  @IsIn(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'])
  to!: string;

  @IsOptional()
  @IsString()
  tracking_no?: string;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class VoidInvoiceDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
