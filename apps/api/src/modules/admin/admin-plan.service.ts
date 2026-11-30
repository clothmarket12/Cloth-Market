// ARCH-008 (6.1) admin.service.ts split: plan half.
// Plan CRUD + subscription lifecycle (subscribe/cancel/verify) + dunning pass.
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import { logJson } from '../../common/observability/json-log';
import { BillingRepository, type SubscriptionRecord } from '../billing/billing.repository';
import { NotificationService, type NotificationLang } from '../notifications/notifications.service';
import { AdminShopService } from './admin-shop.service';

@Injectable()
export class AdminPlanService {
  constructor(
    private readonly shops: AdminShopService,
    private readonly billing: BillingRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    // SYS-ADM-001: per-shop notice + audit for dunning transitions.
    @Optional() private readonly notifications?: NotificationService,
    @Optional() private readonly audit?: AuditService
  ) {}

async listAllPlans(): Promise<unknown[]> {
    if (!this.dataSource) return this.billing.listPlans();
    const rows = await this.dataSource.query(
      `SELECT id::text AS id, name, monthly_price_paisa AS "monthlyPricePaisa",
              yearly_price_paisa AS "yearlyPricePaisa", limits, commission_bps AS "commissionBps",
              commission_cap_paisa AS "commissionCapPaisa", active
       FROM plans
       ORDER BY monthly_price_paisa ASC`
    );
    return rows.map((r: Record<string, unknown>) => ({
      ...r,
      monthlyPricePaisa: Number(r.monthlyPricePaisa ?? 0),
      yearlyPricePaisa: Number(r.yearlyPricePaisa ?? 0),
      commissionBps: Number(r.commissionBps ?? 0),
      commissionCapPaisa: r.commissionCapPaisa != null ? Number(r.commissionCapPaisa) : null
    }));
  }

async createPlan(input: {
    name: string;
    monthly_price_paisa: number;
    yearly_price_paisa: number;
    limits?: Record<string, number>;
    commission_bps?: number;
    commission_cap_paisa?: number | null;
    active?: boolean;
  }): Promise<{ id: string; name: string }> {
    const id = randomUUID();
    if (!this.dataSource) {
      return { id, name: input.name };
    }
    await this.dataSource.query(
      `INSERT INTO plans (id, name, monthly_price_paisa, yearly_price_paisa, limits, commission_bps, commission_cap_paisa, active)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
      [
        id,
        input.name.trim(),
        input.monthly_price_paisa,
        input.yearly_price_paisa,
        JSON.stringify(input.limits ?? { products: 500, staff: 5 }),
        input.commission_bps ?? 0,
        input.commission_cap_paisa ?? null,
        input.active ?? true
      ]
    );
    return { id, name: input.name.trim() };
  }

async updatePlan(
    planId: string,
    input: {
      name?: string;
      monthly_price_paisa?: number;
      yearly_price_paisa?: number;
      limits?: Record<string, number>;
      commission_bps?: number;
      commission_cap_paisa?: number | null;
      active?: boolean;
    }
  ): Promise<unknown> {
    if (!this.dataSource) return { id: planId, ...input };
    const existing: { id: string }[] = await this.dataSource.query('SELECT id::text AS id FROM plans WHERE id = $1', [planId]);
    if (existing.length === 0) throw new HttpException('PLAN_NOT_FOUND', 404);
    await this.dataSource.query(
      `UPDATE plans
          SET name = COALESCE($2, name),
              monthly_price_paisa = COALESCE($3, monthly_price_paisa),
              yearly_price_paisa = COALESCE($4, yearly_price_paisa),
              limits = COALESCE($5::jsonb, limits),
              commission_bps = COALESCE($6, commission_bps),
              commission_cap_paisa = CASE WHEN $7::boolean THEN $8 ELSE commission_cap_paisa END,
              active = COALESCE($9, active)
        WHERE id = $1`,
      [
        planId,
        input.name?.trim() ?? null,
        input.monthly_price_paisa ?? null,
        input.yearly_price_paisa ?? null,
        input.limits ? JSON.stringify(input.limits) : null,
        input.commission_bps ?? null,
        input.commission_cap_paisa !== undefined,
        input.commission_cap_paisa ?? null,
        input.active ?? null
      ]
    );
    const all = (await this.listAllPlans()) as { id: string }[];
    return all.find((p) => p.id === planId);
  }

async subscribeShop(
    shopId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    reason?: string
  ): Promise<SubscriptionRecord> {
    const shop = await this.shops.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    try {
      return await this.billing.subscribe(shopId, planId, cycle, 'admin-assigned', { reason });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'PLAN_NOT_FOUND') throw new HttpException('PLAN_NOT_FOUND', 404);
      throw err;
    }
  }

async cancelShopSubscription(shopId: string, reason: string): Promise<SubscriptionRecord> {
    const shop = await this.shops.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    try {
      // dash-08: billing.cancel targets the latest effective-or-pending row,
      // so for a shop holding an active subscription plus a newer pending
      // request this REJECTS the pending request while the effective plan
      // keeps running ("reject pending" semantics — documented in openapi).
      return await this.billing.cancel(shopId, reason);
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      // AUD-C2-009: map known codes, then rethrow so ProblemFilter redacts the
      // generic 500 instead of echoing an internal message.
      if (message === 'NO_SUBSCRIPTION') throw new HttpException(message, 404);
      if (message === 'ALREADY_CANCELLED') throw new HttpException(message, 409);
      throw err;
    }
  }

async verifyShopSubscription(shopId: string): Promise<unknown> {
    const shop = await this.shops.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    try {
      return await this.billing.verifySubscriptionPayment(shopId);
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'NO_PENDING_SUBSCRIPTION') throw new HttpException('NO_PENDING_SUBSCRIPTION', 404);
      throw err;
    }
  }

async runDunning(): Promise<{ dunning: number; suspended: number }> {
    if (!this.dataSource) return { dunning: 0, suspended: 0 };
    // SYS-ADM-001 (migration 076): the pass now returns the affected tenant
    // ids so each shop can be told and audited individually — the old
    // aggregate-only row could not answer "which shops did this pass hit".
    const rows: {
      dunning: number;
      suspended: number;
      dunning_tenants: string[] | null;
      suspended_tenants: string[] | null;
    }[] = await this.dataSource.query('SELECT * FROM platform_run_dunning()');
    const dunningTenants = Array.isArray(rows?.[0]?.dunning_tenants) ? rows[0].dunning_tenants : [];
    const suspendedTenants = Array.isArray(rows?.[0]?.suspended_tenants) ? rows[0].suspended_tenants : [];
    for (const tenantId of dunningTenants) {
      await this.announceDunning(tenantId, 'subscription_overdue', 'billing.dunning', 'dunning');
    }
    for (const tenantId of suspendedTenants) {
      await this.announceDunning(tenantId, 'subscription_suspended', 'billing.dunning_suspend', 'suspended');
    }
    return {
      dunning: Number(rows?.[0]?.dunning ?? 0),
      suspended: Number(rows?.[0]?.suspended ?? 0)
    };
  }

  /**
   * SYS-ADM-001: tell one affected shop (in_app + owner SMS) and write a
   * per-tenant audit row. A failure for one shop is logged and never aborts
   * the rest of the pass (the state transition already committed).
   */
  private async announceDunning(
    tenantId: string,
    template: 'subscription_overdue' | 'subscription_suspended',
    action: 'billing.dunning' | 'billing.dunning_suspend',
    status: string
  ): Promise<void> {
    try {
      const shop = await this.shops.findShopById(tenantId).catch(() => undefined);
      const payload: Record<string, unknown> = { shop: shop?.name ?? 'your shop', status };
      try {
        const subRows: { plan: string; current_period_end: string }[] = await this.dataSource!.query(
          `SELECT p.name AS plan, s.current_period_end
             FROM subscriptions s JOIN plans p ON p.id = s.plan_id
            WHERE s.tenant_id = $1
            ORDER BY s.created_at DESC, s.id DESC
            LIMIT 1`,
          [tenantId]
        );
        if (subRows[0]) {
          payload.plan = subRows[0].plan;
          payload.until = new Date(subRows[0].current_period_end).toISOString().slice(0, 10);
        }
      } catch {
        // Plan detail is decorative; the notice still goes out.
      }
      await this.notifications?.send({
        tenantId,
        channel: 'in_app',
        template,
        recipient: 'shop',
        payload
      });
      const owner = await this.ownerContact(tenantId);
      if (owner?.phone) {
        const lang: NotificationLang = owner.locale === 'ur' ? 'ur' : 'en';
        await this.notifications?.send({
          tenantId,
          channel: 'sms',
          template,
          recipient: owner.phone,
          payload,
          lang
        });
      }
      this.audit?.record({
        actor: 'system',
        tenantId,
        action,
        resource: 'shop/' + tenantId,
        after: { status }
      });
    } catch (err) {
      logJson('warn', '[dunning] per-shop notice failed', {
        tenantId,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  private async ownerContact(tenantId: string): Promise<{ phone: string; locale: string } | undefined> {
    try {
      const rows: { user_id: string }[] = await this.dataSource!.query(
        `SELECT user_id::text AS user_id
           FROM platform_list_staff($1::uuid)
          WHERE role = 'owner' AND COALESCE(invite_status, 'active') = 'active'
          LIMIT 1`,
        [tenantId]
      );
      if (!rows[0]?.user_id) return undefined;
      const users: { phone: string; locale: string }[] = await this.dataSource!.query(
        'SELECT phone, locale FROM users WHERE id = $1::uuid LIMIT 1',
        [rows[0].user_id]
      );
      return users[0];
    } catch {
      return undefined;
    }
  }
}
