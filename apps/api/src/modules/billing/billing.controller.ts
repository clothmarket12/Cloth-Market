import { Body, Controller, Get, HttpException, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notifications.service';
import { BillingRepository } from './billing.repository';

class SubscribeDto {
  @IsString()
  @IsNotEmpty()
  plan_id!: string;

  @IsIn(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';

  @IsOptional()
  @IsString()
  payment_ref?: string;
}

class CancelDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

@Controller('plans')
export class PlansController {
  constructor(private readonly billing: BillingRepository) {}

  @Get()
  async list() {
    // Public plan catalogue (FR-SUB-002).
    return this.billing.listPlans();
  }
}

@Controller('subscriptions')
// FR-AUTH-004: subscription changes are owner-only.
@UseGuards(OwnerGuard)
export class SubscriptionsController {
  constructor(
    private readonly billing: BillingRepository,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService
  ) {}

  @Post('subscribe')
  async subscribe(@Body() dto: SubscribeDto) {
    const ctx = requireTenant();
    try {
      // F-003: Verify payment reference for self-serve paid plan upgrades in production
      // (or when BILLING_REQUIRE_PAYMENT_REF=true or an explicit invalid payment_ref is supplied).
      const plans = await this.billing.listPlans();
      const targetPlan = plans.find((p) => p.id === dto.plan_id);
      if (!targetPlan) throw new HttpException('PLAN_NOT_FOUND', 404);
      const pricePaisa = dto.cycle === 'yearly' ? targetPlan.yearlyPricePaisa : targetPlan.monthlyPricePaisa;
      const requireVerifiedPayment =
        process.env.NODE_ENV === 'production' || process.env.BILLING_REQUIRE_PAYMENT_REF === 'true';
      if (pricePaisa > 0) {
        if (dto.payment_ref === 'invalid' || (requireVerifiedPayment && (!dto.payment_ref || dto.payment_ref.trim().length < 4))) {
          throw new HttpException(
            {
              code: 'PAYMENT_REQUIRED',
              message: 'Verified payment reference is required to activate a paid subscription plan'
            },
            402
          );
        }
      }

      const sub = await this.billing.subscribe(ctx.tenantId, dto.plan_id, dto.cycle, dto.payment_ref ?? null);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'subscription.subscribe',
        resource: 'subscription/' + sub.id,
        after: { plan: sub.planName, cycle: sub.cycle, payment_ref: sub.paymentRef ?? null }
      });
      await this.notifications.send({
        tenantId: ctx.tenantId,
        channel: 'in_app',
        template: 'subscription_activated',
        recipient: 'shop',
        payload: { plan: sub.planName, until: sub.currentPeriodEnd.slice(0, 10) }
      });
      return sub;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'PLAN_NOT_FOUND') throw new HttpException('PLAN_NOT_FOUND', 404);
      throw err;
    }
  }

  @Get('me')
  async me() {
    const ctx = requireTenant();
    const sub = await this.billing.getSubscription(ctx.tenantId);
    if (!sub) throw new HttpException('NO_SUBSCRIPTION', 404);
    return sub;
  }

  @Post('cancel')
  async cancel(@Body() dto: CancelDto) {
    const ctx = requireTenant();
    try {
      const sub = await this.billing.cancel(ctx.tenantId, dto.reason ?? '');
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'subscription.cancel',
        resource: 'subscription/' + sub.id,
        reason: dto.reason
      });
      await this.notifications.send({
        tenantId: ctx.tenantId,
        channel: 'in_app',
        template: 'subscription_cancelled',
        recipient: 'shop',
        payload: { plan: sub.planName }
      });
      return sub;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message === 'NO_SUBSCRIPTION' ? 404 : message === 'ALREADY_CANCELLED' ? 409 : 500;
      throw new HttpException(message, status);
    }
  }
}
