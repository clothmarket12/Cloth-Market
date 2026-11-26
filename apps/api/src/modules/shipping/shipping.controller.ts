import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { IsArray, IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ShippingRepository } from './shipping.repository';
import { ShippingService } from './shipping.service';

export class ZoneDto {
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

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

class UpdateZoneDto {
  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  areas?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  charge_paisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  free_above_paisa?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  delivery_days?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class FulfillDto {
  @IsOptional()
  @IsString()
  courier?: string;

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsString()
  @IsNotEmpty()
  tracking_no!: string;
}

export class CodDeliveredDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  cod_amount_paisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  collected_paisa?: number;
}

class PickupCodeDto {
  @IsOptional()
  @IsString()
  code?: string;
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
    return this.shipping.listZones(ctx.tenantId, false);
  }

  @Post('zones')
  @UseGuards(OwnerGuard)
  async upsertZone(@Body() dto: ZoneDto) {
    const ctx = requireTenant();
    const zone = await this.shipping.upsertZone(ctx.tenantId, {
      city: dto.city,
      areas: dto.areas,
      chargePaisa: dto.charge_paisa,
      freeAbovePaisa: dto.free_above_paisa,
      deliveryDays: dto.delivery_days,
      active: dto.active
    });
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'zone.upsert', resource: 'zone/' + zone.id });
    return zone;
  }

  @Patch('zones/:zoneId')
  @UseGuards(OwnerGuard)
  async updateZone(@Param('zoneId') zoneId: string, @Body() dto: UpdateZoneDto) {
    const ctx = requireTenant();
    const updated = await this.shipping.updateZone(ctx.tenantId, zoneId, {
      city: dto.city,
      areas: dto.areas,
      chargePaisa: dto.charge_paisa,
      freeAbovePaisa: dto.free_above_paisa,
      deliveryDays: dto.delivery_days,
      active: dto.active
    });
    if (!updated) {
      throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Shipping zone not found' }, 404);
    }
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'zone.update', resource: 'zone/' + zoneId });
    return updated;
  }

  @Delete('zones/:zoneId')
  @UseGuards(OwnerGuard)
  async deleteZone(@Param('zoneId') zoneId: string) {
    const ctx = requireTenant();
    const deleted = await this.shipping.deleteZone(ctx.tenantId, zoneId);
    if (!deleted) {
      throw new HttpException({ code: 'ZONE_NOT_FOUND', message: 'Shipping zone not found' }, 404);
    }
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'zone.delete', resource: 'zone/' + zoneId });
    return { deleted: true };
  }
}

@Controller('orders')
export class FulfillmentController {
  constructor(private readonly service: ShippingService, private readonly audit: AuditService) {}

  @Post(':orderId/fulfill')
  async fulfill(@Param('orderId') orderId: string, @Body() dto: FulfillDto) {
    const ctx = requireTenant();
    const courier = (dto.courier ?? dto.carrier ?? '').trim();
    if (!courier) {
      throw new HttpException({ code: 'COURIER_REQUIRED', message: 'courier is required' }, 400);
    }
    const result = await this.service.fulfill(ctx.tenantId, orderId, courier, dto.tracking_no, ctx.userId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'order.fulfill', resource: 'order/' + orderId });
    return result;
  }

  @Post(':orderId/cod-delivered')
  async codDelivered(@Param('orderId') orderId: string, @Body() dto: CodDeliveredDto) {
    const ctx = requireTenant();
    const amount = dto.cod_amount_paisa ?? dto.collected_paisa;
    if (amount === undefined || amount === null) {
      throw new HttpException({ code: 'COD_AMOUNT_REQUIRED', message: 'cod_amount_paisa is required' }, 400);
    }
    const result = await this.service.codDelivered(ctx.tenantId, orderId, amount, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'order.cod_delivered',
      resource: 'order/' + orderId,
      after: { cod: amount }
    });
    return result;
  }

  @Post(':orderId/pickup-code')
  async pickup(@Param('orderId') orderId: string, @Body() dto?: PickupCodeDto) {
    const ctx = requireTenant();
    if (dto?.code && dto.code.trim().length > 0) {
      const result = await this.service.verifyPickup(ctx.tenantId, orderId, dto.code.trim(), ctx.userId);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'order.pickup_verified',
        resource: 'order/' + orderId
      });
      return result;
    }
    const result = await this.service.pickup(ctx.tenantId, orderId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'order.pickup_code', resource: 'order/' + orderId });
    return result;
  }
}
