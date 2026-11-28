import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUrl } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ApiKeysService } from './api-keys.service';
import { WebhooksService } from './webhooks.service';

export class ApiKeyCreateDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsArray()
  @IsIn(['products:read', 'orders:read', 'orders:pii'], { each: true })
  scopes?: string[];
}

export class WebhookCreateDto {
  @IsUrl({ require_protocol: true })
  url!: string;
}

@Controller('api-keys')
// FR-AUTH-004: integration credentials are owner-only.
@UseGuards(OwnerGuard)
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService, private readonly audit: AuditService) {}

  @Post()
  async create(@Body() dto: ApiKeyCreateDto) {
    const ctx = requireTenant();
    const key = await this.keys.create(ctx.tenantId, dto.name, dto.scopes);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'api_key.create', resource: 'api_key/' + key.id });
    return key;
  }

  @Get()
  async list() {
    const ctx = requireTenant();
    return this.keys.list(ctx.tenantId);
  }

  @Delete(':keyId')
  async deactivate(@Param('keyId') keyId: string) {
    const ctx = requireTenant();
    await this.keys.deactivate(ctx.tenantId, keyId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'api_key.deactivate', resource: 'api_key/' + keyId });
    return { deactivated: true };
  }
}

@Controller('webhooks')
@UseGuards(OwnerGuard)
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService, private readonly audit: AuditService) {}

  @Post()
  async register(@Body() dto: WebhookCreateDto) {
    const ctx = requireTenant();
    const ep = await this.webhooks.register(ctx.tenantId, dto.url);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'webhook.register', resource: 'webhook/' + ep.id, reason: dto.url });
    return ep;
  }

  @Get()
  async list() {
    const ctx = requireTenant();
    return this.webhooks.list(ctx.tenantId);
  }

  @Delete(':endpointId')
  async deactivate(@Param('endpointId') endpointId: string) {
    const ctx = requireTenant();
    await this.webhooks.deactivate(ctx.tenantId, endpointId);
    this.audit.record({ actor: ctx.userId, tenantId: ctx.tenantId, action: 'webhook.deactivate', resource: 'webhook/' + endpointId });
    return { deactivated: true };
  }
}
