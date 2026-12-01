import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  UseGuards
} from '@nestjs/common';
import { IsArray, IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Min } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { assertMoneyPathAuthorized } from '../../common/tenant/money-path-auth';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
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

export class UpdateZoneDto {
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

// shp-03 (2.16): courier provider catalog (exported for the contract suite).
export class CourierProviderDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-z0-9._-]{1,32}$/i)
  code!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  base_url?: string;

  @IsOptional()
  @IsString()
  tracking_url?: string;
}

export class UpdateCourierProviderDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9._-]{1,32}$/i)
  code?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  base_url?: string;

  @IsOptional()
  @IsString()
  tracking_url?: string;
}

export class PickupCodeDto {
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

  // Review fix: the catalog may embed gateway credentials in base_url /
  // tracking_url — owner-only read (OwnerGuard passes read-only support
  // sessions, matching the dashboard's needs).
  @Get('couriers')
  @UseGuards(OwnerGuard)
  async couriers() {
    const ctx = requireTenant();
    return this.service.listCouriers(ctx.tenantId);
  }

  @Post('couriers')
  @UseGuards(OwnerGuard)
  async upsertCourier(@Body() dto: CourierProviderDto) {
    const ctx = requireTenant();
    const provider = await this.service.upsertCourier(ctx.tenantId, {
      code: dto.code,
      name: dto.name ?? dto.code.trim().toUpperCase(),
      enabled: dto.enabled ?? true,
      baseUrl: dto.base_url,
      trackingUrl: dto.tracking_url
    });
    // Review fix: audit the security-sensitive fields.
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'courier.upsert',
      resource: 'courier/' + provider.id,
      after: { code: provider.code, name: provider.name, enabled: provider.enabled, base_url: provider.baseUrl ?? null, tracking_url: provider.trackingUrl ?? null }
    });
    return provider;
  }

  @Patch('couriers/:providerId')
  @UseGuards(OwnerGuard)
  async updateCourier(@Param('providerId') providerId: string, @Body() dto: UpdateCourierProviderDto) {
    const ctx = requireTenant();
    const before = await this.service.listCouriers(ctx.tenantId).then((rows) => rows.find((r) => r.id === providerId));
    const updated = await this.service.updateCourier(ctx.tenantId, providerId, {
      code: dto.code,
      name: dto.name,
      enabled: dto.enabled,
      baseUrl: dto.base_url,
      trackingUrl: dto.tracking_url
    });
    if (!updated) {
      throw new HttpException({ code: 'COURIER_NOT_FOUND', message: 'Courier provider not found' }, 404);
    }
    // Review fix: audit before/after snapshots of the security-sensitive fields.
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'courier.update',
      resource: 'courier/' + providerId,
      before: before
        ? { code: before.code, name: before.name, enabled: before.enabled, base_url: before.baseUrl ?? null, tracking_url: before.trackingUrl ?? null }
        : undefined,
      after: { code: updated.code, name: updated.name, enabled: updated.enabled, base_url: updated.baseUrl ?? null, tracking_url: updated.trackingUrl ?? null }
    });
    return updated;
  }
}

@Controller('orders')
export class FulfillmentController {
  constructor(
    private readonly service: ShippingService,
    private readonly audit: AuditService,
    // SYS2-SEC-002: COD collection recording is a money path — same
    // owner/manager-or-PIN model as cancel/returns/voids.
    @Optional() @Inject(PinService) private readonly pin?: PinService
  ) {}

  @Post(':orderId/fulfill')
  // APIDB-013: openapi.yaml documents 200; Nest's POST default of 201 breaks strict clients.
  @HttpCode(200)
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

  // shp-03 (2.16): shipment detail (booking id, label URL, booking warning)
  // and the printable pack list (FR-SHP-002).
  @Get(':orderId/shipment')
  async shipment(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    return this.service.getShipment(ctx.tenantId, orderId);
  }

  @Get(':orderId/pack-list')
  async packList(@Param('orderId') orderId: string) {
    const ctx = requireTenant();
    return this.service.packList(ctx.tenantId, orderId);
  }

  @Post(':orderId/cod-delivered')
  // APIDB-013: openapi.yaml documents 200; Nest's POST default of 201 breaks strict clients.
  @HttpCode(200)
  async codDelivered(
    @Param('orderId') orderId: string,
    @Body() dto: CodDeliveredDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    const amount = dto.cod_amount_paisa ?? dto.collected_paisa;
    if (amount === undefined || amount === null) {
      throw new HttpException({ code: 'COD_AMOUNT_REQUIRED', message: 'cod_amount_paisa is required' }, 400);
    }
    // SYS2-SEC-002: recording a COD collection writes a payment row, sets
    // paid_paisa, computes commission and awards loyalty points from a
    // client-supplied amount. It is the last money-recording endpoint outside
    // the shared SYS-API-010 gate; require owner/manager (or a single-use PIN
    // elevation) exactly like cancel/returns/void. The gate covers the whole
    // endpoint so passing 0 cannot be used to under-record a collection.
    await assertMoneyPathAuthorized(this.pin, ctx, elevationToken, {
      field: 'pin',
      action: 'record a COD collection'
    });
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
  // APIDB-013: openapi.yaml documents 200; Nest's POST default of 201 breaks strict clients.
  @HttpCode(200)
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
