import { Body, Controller, Get, HttpException, Param, Post, Query } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { getTenantContext } from '../../common/tenant/tenant-context';
import { AdminService } from './admin.service';

class SupportSessionDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

class SuspendShopDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

class SubscribeShopDto {
  @IsString()
  @IsNotEmpty()
  plan_id!: string;

  @IsIn(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';
}

@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService, private readonly audit: AuditService) {}

  private requireAdmin() {
    const ctx = getTenantContext();
    if (!ctx || ctx.role !== 'admin') {
      throw new HttpException({ code: 'ADMIN_REQUIRED', message: 'Admin role required' }, 403);
    }
    return ctx;
  }

  @Get('shops')
  async shops() {
    this.requireAdmin();
    return this.admin.listShops();
  }

  @Post('shops/:shopId/approve')
  async approve(@Param('shopId') shopId: string) {
    const ctx = this.requireAdmin();
    const shop = await this.admin.setStatus(shopId, 'approved');
    this.audit.record({ actor: ctx.userId, tenantId: shop.tenantId, action: 'shop.approve', resource: 'shop/' + shopId });
    return shop;
  }

  @Post('shops/:shopId/suspend')
  async suspend(@Param('shopId') shopId: string, @Body() dto: SuspendShopDto) {
    const ctx = this.requireAdmin();
    const shop = await this.admin.setStatus(shopId, 'suspended', dto.reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'shop.suspend',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    return shop;
  }

  @Post('shops/:shopId/reactivate')
  async reactivate(@Param('shopId') shopId: string) {
    const ctx = this.requireAdmin();
    const shop = await this.admin.setStatus(shopId, 'approved');
    this.audit.record({ actor: ctx.userId, tenantId: shop.tenantId, action: 'shop.reactivate', resource: 'shop/' + shopId });
    return shop;
  }

  @Post('shops/:shopId/support-session')
  async supportSession(@Param('shopId') shopId: string, @Body() dto: SupportSessionDto) {
    const ctx = this.requireAdmin();
    const shop = (await this.admin.listShops()).find((s) => s.id === shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    const session = this.admin.openSupportSession(shop, dto.reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'admin.support_session',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    return session;
  }

  @Post('shops/:shopId/subscribe')
  async subscribe(@Param('shopId') shopId: string, @Body() dto: SubscribeShopDto) {
    const ctx = this.requireAdmin();
    const sub = await this.admin.subscribeShop(shopId, dto.plan_id, dto.cycle);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shopId,
      action: 'admin.subscribe_shop',
      resource: 'shop/' + shopId,
      after: { plan: dto.plan_id, cycle: dto.cycle }
    });
    return sub;
  }

  @Get('audit-log')
  auditLog(@Query('action') action?: string) {
    this.requireAdmin();
    return this.audit.list(action);
  }

  @Get('outbox')
  async outbox() {
    this.requireAdmin();
    const [stats, recent, stuck] = await Promise.all([
      this.admin.outboxStats(),
      this.admin.outboxRecent(50),
      this.admin.outboxStuck(5)
    ]);
    return {
      stats,
      stuck,
      recent: recent.map((r: Record<string, unknown>) => ({
        id: r.id,
        tenantId: r.tenant_id,
        kind: r.kind,
        status: r.status,
        attempts: Number(r.attempts),
        lastError: r.last_error ?? null,
        nextAttemptAt: r.next_attempt_at,
        createdAt: r.created_at
      }))
    };
  }
}
