import { Body, Controller, Get, HttpException, Post, UseGuards } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { NotificationService } from '../notifications/notifications.service';
import { BillingRepository } from './billing.repository';

export class SubscribeDto {
  @IsString()
  @IsNotEmpty()
  plan_id!: string;

  @IsIn(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';

  @IsOptional()
  @IsString()
  payment_ref?: string;
}

export class CancelDto {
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
      // dash-08 (Phase 2): self-serve paid activation is CAPTURED, not granted.
      // A client-supplied payment_ref is never proof of payment (SEC-002), so a
      // paid request lands as 'pending_payment' with no plan entitlements; a
      // platform admin verifies the payment via
      // POST /admin/shops/:shopId/subscription/verify, which activates it.
      const plans = await this.billing.listPlans();
      const targetPlan = plans.find((p) => p.id === dto.plan_id);
      if (!targetPlan) throw new HttpException('PLAN_NOT_FOUND', 404);
      const pricePaisa = dto.cycle === 'yearly' ? targetPlan.yearlyPricePaisa : targetPlan.monthlyPricePaisa;

      if (pricePaisa > 0) {
        const ref = (dto.payment_ref ?? '').trim();
        if (ref.length < 4) {
          throw new HttpException(
            {
              code: 'PAYMENT_REF_REQUIRED',
              message: 'A payment reference of at least 4 characters is required to request a paid plan'
            },
            400
          );
        }
        const sub = await this.billing.subscribe(ctx.tenantId, dto.plan_id, dto.cycle, ref, {
          status: 'pending_payment'
        });
        this.audit.record({
          actor: ctx.userId,
          tenantId: ctx.tenantId,
          action: 'subscription.upgrade_requested',
          resource: 'subscription/' + sub.id,
          after: { plan: sub.planName, cycle: sub.cycle, payment_ref: ref, status: sub.status }
        });
        await this.notifications.send({
          tenantId: ctx.tenantId,
          channel: 'in_app',
          template: 'subscription_payment_pending',
          recipient: 'shop',
          payload: { plan: sub.planName }
        });
        return sub;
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
    // Latest effective-or-pending row: the dashboard shows an in-flight
    // upgrade request while the current plan keeps its entitlements (limit
    // enforcement uses getSubscription, which stays effective-only).
    const sub = await this.billing.getLatestSubscription(ctx.tenantId);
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
      // AUD-C1-011: map only the known repository codes; rethrow everything else
      // so ProblemFilter emits its redacted generic INTERNAL_ERROR (and logs the
      // stack) rather than echoing an arbitrary internal message in a 500.
      if (message === 'NO_SUBSCRIPTION') throw new HttpException('NO_SUBSCRIPTION', 404);
      if (message === 'ALREADY_CANCELLED') throw new HttpException('ALREADY_CANCELLED', 409);
      throw err;
    }
  }
}
