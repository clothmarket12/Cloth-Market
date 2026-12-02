import { Body, Controller, Get, Headers, HttpException, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { Readable } from 'node:stream';
import { JwtService } from '@nestjs/jwt';
import { IsArray, ArrayMaxSize, ArrayMinSize, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { getTenantContext, requireTenant } from '../../common/tenant/tenant-context';
import { AdminService, type AdminShopRecord } from './admin.service';
import { AuditLogQueryDto, ListShopsQueryDto } from './dto/admin-query.dto';
import { NotificationService, type NotificationLang } from '../notifications/notifications.service';

export class SupportSessionDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

// adm-06: the one-time support code exchange — no admin auth required, the
// code itself is the bearer (32 hex chars, 128 bits of entropy).
export class SupportCodeDto {
  @IsString()
  @Matches(/^[0-9a-f]{32}$/)
  code!: string;
}

export class SuspendShopDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class SubscribeShopDto {
  @IsString()
  @IsNotEmpty()
  plan_id!: string;

  @IsIn(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';

  // adm-12: recorded as the retired subscription's cancelReason when an
  // effective row is replaced (admin-reassign).
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class AdminPlanDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsInt()
  @Min(0)
  monthly_price_paisa!: number;

  @IsInt()
  @Min(0)
  yearly_price_paisa!: number;

  @IsOptional()
  @IsObject()
  limits?: Record<string, number>;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  commission_bps?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  commission_cap_paisa?: number | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateAdminPlanDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  monthly_price_paisa?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  yearly_price_paisa?: number;

  @IsOptional()
  @IsObject()
  limits?: Record<string, number>;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  commission_bps?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  commission_cap_paisa?: number | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class PlatformSettingDto {
  @IsString()
  @Matches(/^[a-z0-9._-]{1,64}$/)
  key!: string;

  @IsString()
  @MaxLength(512)
  value!: string;
}

export class UserStatusDto {
  @IsIn(['active', 'blocked'])
  status!: 'active' | 'blocked';
}

class ListUsersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page_size?: number;
}

class ListReportsQueryDto {
  @IsOptional()
  @IsIn(['dispute', 'content'])
  kind?: 'dispute' | 'content';

  @IsOptional()
  @IsIn(['open', 'resolved', 'dismissed'])
  status?: 'open' | 'resolved' | 'dismissed';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page_size?: number;
}

export class ResolveReportDto {
  @IsIn(['resolve', 'dismiss'])
  action!: 'resolve' | 'dismiss';

  // adm-16: rule in favour of a party (FR-ADM-005) — recorded as the case outcome.
  @IsOptional()
  @IsIn(['ruled_buyer', 'ruled_shop'])
  ruling?: 'ruled_buyer' | 'ruled_shop';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  resolution?: string;
}

export class RemedyReportDto {
  @IsIn(['refund', 'cancel'])
  action!: 'refund' | 'cancel';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount_paisa?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ModerateReportDto {
  @IsIn(['approve', 'remove', 'ban'])
  action!: 'approve' | 'remove' | 'ban';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class BulkReportsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  ids!: string[];

  @IsIn(['resolve', 'dismiss', 'approve', 'remove', 'ban'])
  action!: 'resolve' | 'dismiss' | 'approve' | 'remove' | 'ban';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  resolution?: string;
}

@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService
  ) {}

  private requireAdmin() {
    const ctx = getTenantContext();
    if (!ctx || ctx.role !== 'admin') {
      throw new HttpException({ code: 'ADMIN_REQUIRED', message: 'Admin role required' }, 403);
    }
    return ctx;
  }

  /**
   * adm-17: notify a shop owner about a lifecycle decision. in_app lands in the
   * dashboard inbox; SMS reaches the owner phone (register_shop always creates
   * an owner role_assignment, so the lookup normally succeeds).
   */
  private async notifyShopDecision(
    shop: { tenantId: string; name: string },
    template: string,
    reason?: string | null
  ): Promise<void> {
    const payload = { shop: shop.name, reason: reason ?? '' };
    await this.notifications.send({
      tenantId: shop.tenantId,
      channel: 'in_app',
      template,
      recipient: 'shop',
      payload
    });
    const owner = await this.admin.getOwnerContact(shop.tenantId);
    if (owner?.phone) {
      const lang: NotificationLang = owner.locale === 'ur' ? 'ur' : 'en';
      await this.notifications.send({
        tenantId: shop.tenantId,
        channel: 'sms',
        template,
        recipient: owner.phone,
        payload,
        lang
      });
    }
  }

  /** adm-17: notify both dispute parties — the shop (in_app) and the reporter (SMS). */
  private async notifyDisputeOutcome(
    report: { tenantId: string | null; reporterUserId: string | null; targetId: string; resolution: string | null },
    action: 'resolve' | 'dismiss'
  ): Promise<void> {
    const template = action === 'resolve' ? 'dispute_resolved' : 'dispute_dismissed';
    const payload = { target: report.targetId, resolution: report.resolution ?? '' };
    if (report.tenantId) {
      await this.notifications.send({
        tenantId: report.tenantId,
        channel: 'in_app',
        template,
        recipient: 'shop',
        payload
      });
      if (report.reporterUserId) {
        const reporter = await this.admin.getUserContact(report.reporterUserId);
        if (reporter?.phone) {
          const lang: NotificationLang = reporter.locale === 'ur' ? 'ur' : 'en';
          await this.notifications.send({
            tenantId: report.tenantId,
            channel: 'sms',
            template,
            recipient: reporter.phone,
            payload,
            lang
          });
        }
      }
    }
  }

  @Get('shops')
  async shops(@Query() query: ListShopsQueryDto) {
    this.requireAdmin();
    return this.admin.listShops({
      q: query.q,
      status: query.status,
      plan: query.plan,
      includeDeleted: query.include_deleted === true,
      limit: query.limit,
      cursor: query.cursor
    });
  }

  // adm-25: in-console shop workspace (FR-ADM-001 / API-Spec section 9).
  // Read-only; the audited access event remains the support-session issuance
  // (BR-03), whose reason the console renders as the workspace banner.
  @Get('shops/:shopId')
  async shopDetail(@Param('shopId', new ParseUUIDPipe()) shopId: string) {
    this.requireAdmin();
    return this.admin.getShopDetail(shopId);
  }

  @Get('kpis')
  async kpis() {
    this.requireAdmin();
    return this.admin.getPlatformKpis();
  }

  @Get('plans')
  async listPlans() {
    this.requireAdmin();
    return this.admin.listAllPlans();
  }

  @Post('plans')
  async createPlan(@Body() dto: AdminPlanDto) {
    const ctx = this.requireAdmin();
    const plan = await this.admin.createPlan(dto);
    this.audit.record({ actor: ctx.userId, tenantId: null, action: 'admin.plan_create', resource: 'plan/' + plan.id, after: plan });
    return plan;
  }

  @Patch('plans/:planId')
  async updatePlan(@Param('planId', new ParseUUIDPipe()) planId: string, @Body() dto: UpdateAdminPlanDto) {
    const ctx = this.requireAdmin();
    const plan = await this.admin.updatePlan(planId, dto);
    this.audit.record({ actor: ctx.userId, tenantId: null, action: 'admin.plan_update', resource: 'plan/' + planId, after: dto });
    return plan;
  }

  /**
   * SYS-ADM-003: each lifecycle endpoint has ONE meaning. Without this guard
   * the console could call Approve on a suspended shop (audited as
   * shop.approve) or on a deleted shop instead of Restore; the audit log and
   * the owner notification then mislabelled what really happened. The DB
   * function already rejects some impossible transitions; this narrows each
   * endpoint to its intended source state so the six audit actions stay the
   * source of truth.
   */
  private async assertShopLifecycle(shopId: string, allowed: AdminShopRecord['status'][]): Promise<void> {
    const shop = await this.admin.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    if (!allowed.includes(shop.status)) {
      throw new HttpException(
        {
          code: 'INVALID_TRANSITION',
          message:
            'Shop is ' + shop.status + '; this action requires ' + allowed.join(' or ')
        },
        409
      );
    }
  }

  @Post('shops/:shopId/approve')
  async approve(@Param('shopId', new ParseUUIDPipe()) shopId: string) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['pending']);
    const shop = await this.admin.setStatus(shopId, 'approved');
    this.audit.record({ actor: ctx.userId, tenantId: shop.tenantId, action: 'shop.approve', resource: 'shop/' + shopId });
    await this.notifyShopDecision(shop, 'shop_approved');
    return shop;
  }

  @Post('shops/:shopId/reject')
  async reject(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SuspendShopDto) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['pending']);
    const reason = dto.reason ?? 'Rejected during onboarding review';
    const shop = await this.admin.setStatus(shopId, 'suspended', reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'shop.reject',
      resource: 'shop/' + shopId,
      reason
    });
    await this.notifyShopDecision(shop, 'shop_rejected', reason);
    return shop;
  }

  @Post('shops/:shopId/suspend')
  async suspend(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SuspendShopDto) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['approved']);
    const shop = await this.admin.setStatus(shopId, 'suspended', dto.reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'shop.suspend',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    await this.notifyShopDecision(shop, 'shop_suspended', dto.reason);
    return shop;
  }

  @Post('shops/:shopId/reactivate')
  async reactivate(@Param('shopId', new ParseUUIDPipe()) shopId: string) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['suspended']);
    const shop = await this.admin.setStatus(shopId, 'approved');
    this.audit.record({ actor: ctx.userId, tenantId: shop.tenantId, action: 'shop.reactivate', resource: 'shop/' + shopId });
    await this.notifyShopDecision(shop, 'shop_reactivated');
    return shop;
  }

  @Post('shops/:shopId/delete')
  async softDelete(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SuspendShopDto) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['pending', 'approved', 'suspended']);
    const shop = await this.admin.setStatus(shopId, 'deleted', dto.reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'shop.delete',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    return shop;
  }

  @Post('shops/:shopId/restore')
  async restore(@Param('shopId', new ParseUUIDPipe()) shopId: string) {
    const ctx = this.requireAdmin();
    await this.assertShopLifecycle(shopId, ['deleted']);
    const shop = await this.admin.setStatus(shopId, 'approved');
    this.audit.record({ actor: ctx.userId, tenantId: shop.tenantId, action: 'shop.restore', resource: 'shop/' + shopId });
    await this.notifyShopDecision(shop, 'shop_reactivated');
    return shop;
  }

  @Post('shops/:shopId/support-session')
  async supportSession(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SupportSessionDto) {
    const ctx = this.requireAdmin();
    const shop = await this.admin.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    const session = await this.admin.openSupportSession(shop, dto.reason, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shop.tenantId,
      action: 'admin.support_session',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    return session;
  }

  // adm-06: one-time code → scoped JWT. Deliberately NOT requireAdmin: the
  // code is the bearer credential; tenant.middleware treats tokenless
  // requests as role 'customer' (no block) and the standard rate limit
  // (120/min per IP) is ample for per-tab-click exchanges.
  @Post('support-session/exchange')
  async exchangeSupport(@Body() dto: SupportCodeDto) {
    return this.admin.exchangeSupportCode(dto.code);
  }

  @Post('shops/:shopId/subscribe')
  async subscribe(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SubscribeShopDto) {
    const ctx = this.requireAdmin();
    const sub = await this.admin.subscribeShop(shopId, dto.plan_id, dto.cycle, dto.reason);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shopId,
      action: 'admin.subscribe_shop',
      resource: 'shop/' + shopId,
      after: { plan: dto.plan_id, cycle: dto.cycle, reason: dto.reason ?? null }
    });
    // adm-17: admin-driven plan changes notify the shop inbox.
    await this.notifications.send({
      tenantId: shopId,
      channel: 'in_app',
      template: 'subscription_activated',
      recipient: 'shop',
      payload: { plan: sub.planName, until: sub.currentPeriodEnd.slice(0, 10) }
    });
    return sub;
  }

  @Post('shops/:shopId/subscription/cancel')
  async cancelSubscription(@Param('shopId', new ParseUUIDPipe()) shopId: string, @Body() dto: SuspendShopDto) {
    const ctx = this.requireAdmin();
    const sub = await this.admin.cancelShopSubscription(shopId, dto.reason ?? 'Cancelled by platform admin');
    this.audit.record({
      actor: ctx.userId,
      tenantId: shopId,
      action: 'admin.cancel_subscription',
      resource: 'shop/' + shopId,
      reason: dto.reason
    });
    // adm-17: admin cancellations notify the shop inbox.
    await this.notifications.send({
      tenantId: shopId,
      channel: 'in_app',
      template: 'subscription_cancelled',
      recipient: 'shop',
      payload: { plan: sub.planName }
    });
    return sub;
  }

  // dash-08: verify a shop's captured payment and activate the pending plan.
  @Post('shops/:shopId/subscription/verify')
  async verifySubscription(@Param('shopId', new ParseUUIDPipe()) shopId: string) {
    const ctx = this.requireAdmin();
    const sub = await this.admin.verifyShopSubscription(shopId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: shopId,
      action: 'admin.verify_subscription',
      resource: 'shop/' + shopId,
      after: { plan: (sub as { planName?: string }).planName ?? null, status: (sub as { status?: string }).status ?? null }
    });
    return sub;
  }

  @Get('audit-log')
  async auditLog(
    @Query() query: AuditLogQueryDto,
    @Res({ passthrough: true }) res?: any
  ): Promise<unknown | StreamableFile> {
    this.requireAdmin();
    const format = query.format ?? 'json';
    const filters = {
      action: query.action,
      actor: query.actor,
      tenantId: query.tenant_id,
      from: query.from,
      to: query.to
    };
    if (format === 'csv') {
      // adm-15: full filtered export, capped and streamed (header + TOTAL footer).
      const { lines } = await this.admin.auditCsvStream(filters);
      res?.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res?.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
      return new StreamableFile(Readable.from(lines));
    }
    const page = await this.audit.listPage(filters, query.limit ?? 100, query.cursor);
    return {
      data: page.rows,
      meta: { next_cursor: page.nextCursor, has_more: page.hasMore, total: page.total }
    };
  }

  // E1: overdue subscription lifecycle pass (cron-able; also runs on demand).
  @Post('billing/run-dunning')
  async runDunning() {
    const ctx = this.requireAdmin();
    const result = await this.admin.runDunning();
    this.audit.record({
      actor: ctx.userId,
      tenantId: null,
      action: 'admin.billing.dunning_run',
      resource: 'billing/dunning',
      after: result
    });
    return result;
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

  @Post('outbox/:id/retry')
  async retryOutbox(@Param('id', new ParseUUIDPipe()) id: string) {
    const ctx = this.requireAdmin();
    const res = await this.admin.retryOutbox(id);
    this.audit.record({ actor: ctx.userId, tenantId: null, action: 'admin.outbox_retry', resource: 'outbox/' + id });
    return res;
  }

  // E14: platform settings with masked secrets. Values never leave the API.
  @Get('platform/settings')
  async platformSettings() {
    this.requireAdmin();
    return this.admin.listPlatformSettings();
  }

  @Patch('platform/settings')
  async setPlatformSetting(@Body() dto: PlatformSettingDto) {
    const ctx = this.requireAdmin();
    const result = await this.admin.setPlatformSetting(dto.key, dto.value, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: null,
      action: 'platform.setting_set',
      resource: 'setting/' + dto.key
    });
    return result;
  }

  // E14: platform user management. password_hash/totp_secret are never selected.
  @Get('users')
  async listUsers(@Query() query: ListUsersQueryDto) {
    this.requireAdmin();
    return this.admin.listUsers((query.search ?? '').trim(), query.page ?? 1, query.page_size ?? 20);
  }

  @Post('users/:userId/status')
  async setUserStatus(@Param('userId', new ParseUUIDPipe()) userId: string, @Body() dto: UserStatusDto) {
    const ctx = this.requireAdmin();
    if (dto.status === 'blocked' && ctx.userId === userId) {
      throw new HttpException({ code: 'CANNOT_BLOCK_SELF', message: 'You cannot block your own account' }, 400);
    }
    const user = await this.admin.setUserStatus(userId, dto.status);
    this.audit.record({
      actor: ctx.userId,
      tenantId: null,
      action: 'admin.user_status',
      resource: 'user/' + userId,
      after: { status: dto.status }
    });
    return user;
  }

  // E14 (CM-076/CM-077): dispute & moderation queue.
  @Get('reports')
  async listReports(@Query() query: ListReportsQueryDto) {
    this.requireAdmin();
    return this.admin.listReports(
      { kind: query.kind, status: query.status },
      query.page ?? 1,
      query.page_size ?? 20
    );
  }

  @Post('reports/:id/resolve')
  async resolveReport(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ResolveReportDto) {
    const ctx = this.requireAdmin();
    const report = await this.admin.resolveReport(id, dto.action, dto.resolution ?? null, ctx.userId, dto.ruling ?? null);
    this.audit.record({
      actor: ctx.userId,
      tenantId: report.tenantId,
      action: 'admin.report_resolve',
      resource: 'report/' + id,
      after: { action: dto.action, resolution: dto.resolution ?? null, ruling: dto.ruling ?? null }
    });
    await this.notifyDisputeOutcome(report, dto.action);
    return report;
  }

  // adm-16: case detail — report row + reporter + target (order/product/shop)
  // detail + case history from the audit log.
  @Get('reports/:id')
  async reportDetail(@Param('id', new ParseUUIDPipe()) id: string) {
    this.requireAdmin();
    return this.admin.getReportDetail(id);
  }

  // adm-16: financial/order remedies on a dispute (refund / cancel). Rule in
  // favour of a party stays on the existing resolve endpoint via `ruling`.
  @Post('reports/:id/remedy')
  async remedyReport(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RemedyReportDto) {
    const ctx = this.requireAdmin();
    const result = await this.admin.remedyReport(id, dto.action, dto.amount_paisa ?? null, dto.note ?? null, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: (result as { tenantId?: string | null }).tenantId ?? null,
      action: 'admin.report_remedy',
      resource: 'report/' + id,
      after: { action: dto.action, amountPaisa: (result as { remedyPaisa?: number | null }).remedyPaisa ?? null, note: dto.note ?? null }
    });
    return result;
  }

  // adm-16: content moderation (approve/remove/ban) — resolves the report.
  @Post('reports/:id/moderate')
  async moderateReport(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ModerateReportDto) {
    const ctx = this.requireAdmin();
    const result = await this.admin.moderateReport(id, dto.action, dto.note ?? null, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: (result as { tenantId?: string | null }).tenantId ?? null,
      action: 'admin.report_moderate',
      resource: 'report/' + id,
      after: { action: dto.action, note: dto.note ?? null }
    });
    return result;
  }

  // adm-16: bulk resolve/dismiss/approve/remove/ban for both queues.
  @Post('reports/bulk')
  async bulkReports(@Body() dto: BulkReportsDto) {
    const ctx = this.requireAdmin();
    const result = await this.admin.bulkReports(dto.ids, dto.action, dto.resolution ?? null, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: null,
      action: 'admin.reports_bulk',
      resource: 'reports/bulk',
      after: { action: dto.action, count: dto.ids.length, failed: result.results.filter((r) => !r.ok).length }
    });
    return result;
  }
}

export class RegisterShopDto {
  @IsString()
  @IsNotEmpty()
  slug!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsString()
  @IsNotEmpty()
  owner_phone!: string;

  @IsOptional()
  @IsString()
  owner_name?: string;

  // APIDB-019: the shop_register OTP proving owner_phone possession
  // (requested via POST /auth/otp/request with purpose=shop_register).
  // @Matches alone is sufficient — an empty string fails /^\d{6}$/.
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

@Controller('shops')
export class ShopPublicController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly jwt: JwtService
  ) {}

  @Post('register')
  async register(@Body() dto: RegisterShopDto, @Headers('authorization') authorization?: string) {
    // SYS4-SEC-002: POST /shops/register is public, but a scoped read-only
    // support-session token must not be able to register a new shop. The
    // tenant middleware treats this route as a tokenless passthrough, so the
    // scoped claim is checked directly here (mirrors resolvePhone's
    // TOKEN_SCOPE_INVALID default-deny in auth.controller.ts).
    if (authorization?.startsWith('Bearer ')) {
      let payload: Record<string, unknown>;
      try {
        payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
      } catch {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401);
      }
      if (payload.scoped === true) {
        throw new HttpException(
          { code: 'TOKEN_SCOPE_INVALID', message: 'Read-only support tokens cannot register shops' },
          403
        );
      }
    }
    const result = await this.admin.registerShop({
      slug: dto.slug,
      name: dto.name,
      city: dto.city,
      ownerPhone: dto.owner_phone,
      ownerName: dto.owner_name,
      otpCode: dto.code
    });
    this.audit.record({
      actor: result.owner_user_id,
      tenantId: result.tenant_id,
      action: 'shop.register',
      resource: 'shop/' + result.tenant_id,
      after: { slug: result.slug, name: result.name }
    });
    // adm-19: record the platform-toggle-driven approval as its own event so
    // the audit trail distinguishes it from a human admin action.
    if (result.status === 'approved') {
      this.audit.record({
        actor: 'system',
        tenantId: result.tenant_id,
        action: 'shop.auto_approve',
        resource: 'shop/' + result.tenant_id,
        after: { setting: 'shop.auto_approve' }
      });
    }
    // APIDB-019: never expose the owner user UUID to unauthenticated callers.
    const { owner_user_id: _ownerUserId, ...publicResult } = result;
    return publicResult;
  }
}

export class UpdateShopSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  logo_url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  banner_url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  return_policy?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  invoice_prefix?: string;

  @IsOptional()
  tax_classes?: unknown;

  // loy-02: per-tenant loyalty economics; validated in updateShopSettings.
  @IsOptional()
  loyalty_config?: unknown;

  @IsOptional()
  @IsObject()
  extra?: Record<string, unknown>;
}

@Controller('shop')
@UseGuards(OwnerGuard)
export class ShopSettingsController {
  constructor(private readonly admin: AdminService, private readonly audit: AuditService) {}

  @Get('settings')
  async getSettings() {
    const ctx = requireTenant();
    return this.admin.getShopSettings(ctx.tenantId);
  }

  // E3: read-only shop setup checklist. Same owner/admin guard and tenant
  // scoping as the settings endpoints; never mutates anything.
  @Get('onboarding')
  async getOnboarding() {
    const ctx = requireTenant();
    return this.admin.getOnboarding(ctx.tenantId);
  }

  @Patch('settings')
  async updateSettings(@Body() dto: UpdateShopSettingsDto) {
    const ctx = requireTenant();
    const patch: Record<string, unknown> = { ...(dto.extra ?? {}) };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.city !== undefined) patch.city = dto.city;
    if (dto.phone !== undefined) patch.phone = dto.phone;
    if (dto.address !== undefined) patch.address = dto.address;
    if (dto.logo_url !== undefined) patch.logo_url = dto.logo_url;
    if (dto.banner_url !== undefined) patch.banner_url = dto.banner_url;
    if (dto.return_policy !== undefined) patch.return_policy = dto.return_policy;
    if (dto.invoice_prefix !== undefined) patch.invoice_prefix = dto.invoice_prefix;
    if (dto.tax_classes !== undefined) patch.tax_classes = dto.tax_classes;
    if (dto.loyalty_config !== undefined) patch.loyalty_config = dto.loyalty_config;
    const updated = await this.admin.updateShopSettings(ctx.tenantId, patch);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'shop.settings_update',
      resource: 'shop/' + ctx.tenantId,
      after: patch
    });
    return updated;
  }
}
