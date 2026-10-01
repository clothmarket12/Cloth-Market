import { Body, Controller, Get, HttpException, Param, Post } from '@nestjs/common';
import { IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ShippingRepository } from './shipping.repository';
import { ShippingService } from './shipping.service';

class ZoneDto {
  @IsString()
  @IsNotEmpty()
  city!: string;

  @IsArray()
  @IsString({ each: true })
  areas!: string[];

  @IsInt()
  @Min(0)
  charge_paisa!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  free_above_paisa?: number;

  @IsInt()
  @Min(1)
  delivery_days!: number;
}

class FulfillDto {
  @IsString()
  @IsNotEmpty()
  courier!: string;

  @IsString()
  @IsNotEmpty()
  tracking_no!: string;
}

class CodDeliveredDto {
  @IsInt()
  @Min(0)
  cod_amount_paisa!: number;
}

@Controller('shipping')
export class ShippingController {
  constructor(
    private readonly shipping: ShippingRepository,
    private readonly service: ShippingService,
    private readonly audit: AuditService
  ) {}

  @Get('zones')
  async zones() {
    const ctx = requireTenant();
    return this.shipping.listZones(ctx.tenantId);
  }

  @Post('zones')
  async upsertZone(@Body() dto: ZoneDto) {
    const ctx = requireTenant();
    const zone = await this.shipping.upsertZone(ctx.tenantId, {
      city: dto.city,
      areas: dto.areas,
      chargePaisa: dto.charge_paisa,
      freeAbovePaisa: dto.free_above_paisa,
      deliveryDays: dto.delivery_days
    });
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'zone.upsert', resource: 'zone/' + zone.id });
    return zone;
  }
}

@Controller('orders')
export class FulfillmentController {
  constructor(private readonly service: ShippingService, private readonly audit: AuditService) {}

  @Post(':orderId/fulfill')
  async fulfill(@Param('orderId') orderId: string, @Body() dto: FulfillDto) {
    const ctx = requireTenant();
    const result = await this.service.fulfill(ctx.tenantId, orderId, dto.courier, dto.tracking_no, ctx.userId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'order.fulfill', resource: 'order/' + orderId });
    return result;
  }

  @Post(':orderId/cod-delivered')
  async codDelivered(@Param('orderId') orderId: string, @Body() dto: CodDeliveredDto) {
    const ctx = requireTenant();
    const result = await this.service.codDelivered(ctx.tenantId, orderId, dto.cod_amount_paisa, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'order.cod_delivered',
      resource: 'order/' + orderId,
      after: { cod: dto.cod_amount_paisa }
    });
    return result;
  }

  @Post(':orderId/pickup-code')
  async pickup(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    const result = await this.service.pickup(ctx.tenantId, orderId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'order.pickup_code', resource: 'order/' + orderId });
    return result;
  }
}
