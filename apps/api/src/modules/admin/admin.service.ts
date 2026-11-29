import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { BillingRepository, type SubscriptionRecord } from '../billing/billing.repository';
import { CustomerRepository } from '../customers/customer.repository';
import { EARN_DIVISOR_PAISA, LoyaltyRepository } from '../loyalty/loyalty.repository';
import { NotificationService } from '../notifications/notifications.service';
import { OrdersRepository } from '../orders/orders.repository';
import { OrdersService } from '../orders/orders.service';
import { withTx } from '../../database/tx-context';
import { CatalogRepository } from '../catalog/catalog.repository';
import { ShippingRepository } from '../shipping/shipping.repository';
import { AuthService } from '../auth/auth.service';
import { OtpService } from '../auth/otp.service';
import { buildOnboardingSummary, OnboardingSummary } from './onboarding.util';
import {
  maskSecretValue,
  PLATFORM_SETTINGS_SCHEMA,
  platformSettingDefault,
  resolvePlatformSettingValue,
  validatePlatformSetting
} from './settings.util';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyConfig, parseLoyaltyConfig } from '../loyalty/loyalty.repository';
import { AuditService, type AuditEntry, type AuditListFilters } from '../../common/audit/audit.service';
import { csvLines, exportRowCap, type ExportColumn } from '../reports/sales-export';

export interface AdminShopRecord {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  city: string;
  status: 'pending' | 'approved' | 'suspended' | 'deleted';
  suspendedReason: string | null;
  createdAt: string;
}

export interface ShopOwnerContact {
  name: string;
  phone: string;
  email: string | null;
}

// adm-09 (6.50): server-side query for the platform shops list.
export interface AdminShopListQuery {
  q?: string;
  status?: 'pending' | 'approved' | 'suspended' | 'deleted';
  plan?: string;
  includeDeleted?: boolean;
  limit?: number;
  cursor?: string;
}

export interface AdminShopListRecord extends AdminShopRecord {
  planId: string | null;
  planName: string;
  subscriptionCycle: 'monthly' | 'yearly' | null;
  subscriptionStatus: string | null;
  subscriptionPeriodEnd: string | null;
  mrrPaisa: number;
}

export interface PageMeta {
  next_cursor: string | null;
  has_more: boolean;
  total: number;
}

export interface PageResult<T> {
  data: T[];
  meta: PageMeta;
}

export interface PlatformSettingRow {
  key: string;
  set: boolean;
  preview: string;
  type?: string;
  /** Raw value for typed non-secret controls (boolean/integer only). */
  value?: string;
  reserved?: boolean;
  legacy?: boolean;
  source?: 'schema' | 'legacy';
  doc?: string;
}

const ADMIN_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// adm-09/adm-15: opaque keyset cursors (base64url JSON).
function encodeAdminCursor(payload: { t?: string; i?: string; m?: number }): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeAdminCursor(cursor: string): { t?: string; i?: string; m?: number } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      t?: unknown;
      i?: unknown;
      m?: unknown;
    };
    return {
      t: typeof parsed.t === 'string' ? parsed.t : undefined,
      i: typeof parsed.i === 'string' ? parsed.i : undefined,
      m: typeof parsed.m === 'number' ? parsed.m : undefined
    };
  } catch {
    return null;
  }
}

export interface AdminShopDetail extends AdminShopRecord {
  owner: ShopOwnerContact | null;
  counts: { products: number; orders: number; invoices: number; customers: number };
  settings: { city: string; phone: string; address: string; tax_classes: unknown; invoice_prefix: string };
  planId: string | null;
  planName: string;
  subscriptionCycle: 'monthly' | 'yearly' | null;
  subscriptionStatus: string | null;
}

// H-02: shop lifecycle actions persist to the tenants table (status drives
// the middleware suspension enforcement). The in-memory array remains only
// as the no-database fallback.
@Injectable()
export class AdminService {
  private readonly fallbackShops: AdminShopRecord[] = [
    {
      id: randomUUID(),
      tenantId: '11111111-1111-4111-8111-111111111111',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      suspendedReason: null,
      createdAt: new Date().toISOString()
    }
  ];

  constructor(
    private readonly billing: BillingRepository,
    private readonly jwt: JwtService,
    private readonly shipping: ShippingRepository,
    private readonly catalog: CatalogRepository,
    private readonly auth: AuthService,
    private readonly ordersRepo: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly customersRepo: CustomerRepository,
    private readonly loyaltyRepo: LoyaltyRepository,
    private readonly notifications: NotificationService,
    private readonly otp: OtpService,
    private readonly audit: AuditService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async findShopById(shopId: string): Promise<AdminShopRecord | undefined> {
    if (!this.dataSource) {
      return this.fallbackShops.find((s) => s.id === shopId);
    }
    const rows: {
      id: string;
      slug: string;
      name: string;
      city: string | null;
      status: string;
      suspended_reason: string | null;
      created_at: string;
    }[] = await this.dataSource.query(
      `SELECT id::text AS id, slug, name, NULLIF(settings->>'city','') AS city,
              NULLIF(settings->>'suspended_reason','') AS suspended_reason,
              status::text AS status, created_at::text AS created_at
       FROM tenants
       WHERE id = $1
       LIMIT 1`,
      [shopId]
    );
    if (!rows[0]) return undefined;
    const r = rows[0];
    return {
      id: r.id,
      tenantId: r.id,
      slug: r.slug,
      name: r.name,
      city: r.city ?? '',
      status: r.status as AdminShopRecord['status'],
      suspendedReason: r.suspended_reason ?? null,
      createdAt: new Date(r.created_at).toISOString()
    };
  }

  // adm-09 (6.50): server-side search/filter + newest-first keyset pagination.
  // All the per-shop subscription/MRR work happens in SQL (migration 069) so
  // the list no longer materializes every tenant + subscription + plan row.
  async listShops(query: AdminShopListQuery = {}): Promise<PageResult<AdminShopListRecord>> {
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 25)));
    const includeDeleted = query.includeDeleted === true;
    const decoded = query.cursor ? decodeAdminCursor(query.cursor) : null;
    if (query.cursor && (!decoded || typeof decoded.t !== 'string' || typeof decoded.i !== 'string' || !ADMIN_UUID_RE.test(decoded.i))) {
      throw new HttpException({ code: 'VALIDATION_ERROR', message: 'Invalid cursor' }, 400);
    }
    if (!this.dataSource) {
      return this.listShopsFromMemory(query, limit, includeDeleted);
    }
    type Row = {
      id: string;
      slug: string;
      name: string;
      city: string | null;
      status: string;
      suspended_reason: string | null;
      created_at: Date | string;
      plan_id: string | null;
      plan_name: string | null;
      subscription_cycle: string | null;
      subscription_status: string | null;
      subscription_period_end: Date | string | null;
      mrr_paisa: string | number | null;
    };
    const rows: Row[] = await this.dataSource.query(
      'SELECT * FROM platform_list_shops($1, $2, $3, $4, $5, $6, $7)',
      [
        query.q?.trim() || null,
        query.status ?? null,
        query.plan?.trim() || null,
        includeDeleted,
        limit + 1,
        decoded?.t ?? null,
        decoded?.i ?? null
      ]
    );
    const countRows: { n: string }[] = await this.dataSource.query(
      'SELECT platform_shops_count($1, $2, $3, $4) AS n',
      [query.q?.trim() || null, query.status ?? null, query.plan?.trim() || null, includeDeleted]
    );
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last ? encodeAdminCursor({ t: new Date(last.created_at).toISOString(), i: last.id }) : null;
    return {
      data: pageRows.map((r) => this.mapShopRow(r)),
      meta: { next_cursor: nextCursor, has_more: hasMore, total: Number(countRows?.[0]?.n ?? 0) }
    };
  }

  private mapShopRow(r: {
    id: string;
    slug: string;
    name: string;
    city: string | null;
    status: string;
    suspended_reason: string | null;
    created_at: Date | string;
    plan_id: string | null;
    plan_name: string | null;
    subscription_cycle: string | null;
    subscription_status: string | null;
    subscription_period_end: Date | string | null;
    mrr_paisa: string | number | null;
  }): AdminShopListRecord {
    const cycle = r.subscription_cycle === 'monthly' || r.subscription_cycle === 'yearly' ? r.subscription_cycle : null;
    return {
      id: r.id,
      tenantId: r.id,
      slug: r.slug,
      name: r.name,
      city: r.city ?? '',
      status: r.status as AdminShopRecord['status'],
      suspendedReason: r.suspended_reason ?? null,
      createdAt: new Date(r.created_at).toISOString(),
      planId: r.plan_id ?? null,
      planName: r.plan_name ?? 'None',
      subscriptionCycle: cycle,
      subscriptionStatus: r.subscription_status ?? null,
      subscriptionPeriodEnd: r.subscription_period_end ? new Date(r.subscription_period_end).toISOString() : null,
      mrrPaisa: Number(r.mrr_paisa ?? 0)
    };
  }

  // No-database fallback: same client-side filter/sort/paginate semantics.
  private listShopsFromMemory(
    query: AdminShopListQuery,
    limit: number,
    includeDeleted: boolean
  ): PageResult<AdminShopListRecord> {
    const q = query.q?.trim().toLowerCase() ?? '';
    const filtered = this.fallbackShops
      .filter((s) => (includeDeleted ? true : s.status !== 'deleted'))
      .filter((s) => (query.status ? s.status === query.status : true))
      .filter((s) =>
        q ? s.name.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q) || s.city.toLowerCase().includes(q) : true
      )
      .filter((s) => (query.plan ? 'None'.toLowerCase() === query.plan.toLowerCase() : true))
      .map<AdminShopListRecord>((s) => ({
        ...s,
        planId: null,
        planName: 'None',
        subscriptionCycle: null,
        subscriptionStatus: null,
        subscriptionPeriodEnd: null,
        mrrPaisa: 0
      }))
      .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
    const total = filtered.length;
    if (query.cursor) {
      const decoded = decodeAdminCursor(query.cursor);
      if (decoded?.t && decoded.i) {
        const t = decoded.t;
        const id = decoded.i;
        const start = filtered.findIndex((s) => s.createdAt < t || (s.createdAt === t && s.id < id));
        const pageRows = start < 0 ? [] : filtered.slice(start, start + limit);
        const hasMore = start >= 0 && start + limit < total;
        const last = pageRows[pageRows.length - 1];
        return {
          data: pageRows,
          meta: {
            next_cursor: hasMore && last ? encodeAdminCursor({ t: last.createdAt, i: last.id }) : null,
            has_more: hasMore,
            total
          }
        };
      }
    }
    const pageRows = filtered.slice(0, limit);
    const hasMore = pageRows.length < total;
    const last = pageRows[pageRows.length - 1];
    return {
      data: pageRows,
      meta: {
        next_cursor: hasMore && last ? encodeAdminCursor({ t: last.createdAt, i: last.id }) : null,
        has_more: hasMore,
        total
      }
    };
  }

  // adm-25 (2.11): full shop record for the in-console support workspace —
  // FR-ADM-001 / API-Spec GET /admin/shops/{id}. Owner contact and section
  // counts come from the SECURITY DEFINER functions added in migration 050.
  async getShopDetail(shopId: string): Promise<AdminShopDetail> {
    const shop = await this.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    // Review fix: only the subscription list is needed (the plans lookup was
    // dead code).
    const subs = await this.billing.listSubscriptions();
    const sub = subs.find((item) => item.tenantId === shop.tenantId);
    let owner: ShopOwnerContact | null = null;
    const counts = { products: 0, orders: 0, invoices: 0, customers: 0 };
    let settings: AdminShopDetail['settings'] = {
      city: shop.city,
      phone: '',
      address: '',
      tax_classes: [],
      invoice_prefix: 'INV'
    };
    if (this.dataSource) {
      const ownerRows: { name: string; phone: string; email: string | null }[] = await this.dataSource.query(
        'SELECT * FROM platform_shop_owner($1)',
        [shop.tenantId]
      );
      const o = ownerRows[0];
      if (o) owner = { name: o.name, phone: o.phone, email: o.email ?? null };
      const countRows: { products: string; orders: string; invoices: string; customers: string }[] =
        await this.dataSource.query('SELECT * FROM platform_shop_counts($1)', [shop.tenantId]);
      const c = countRows[0];
      if (c) {
        counts.products = Number(c.products);
        counts.orders = Number(c.orders);
        counts.invoices = Number(c.invoices);
        counts.customers = Number(c.customers);
      }
      const settingsRows: { settings: Record<string, unknown>; tax_classes: unknown; invoice_prefix: string }[] =
        await this.dataSource.query(
          'SELECT settings, tax_classes, invoice_prefix FROM tenants WHERE id = $1 LIMIT 1',
          [shop.tenantId]
        );
      const s = settingsRows[0];
      if (s) {
        const raw = (s.settings ?? {}) as Record<string, unknown>;
        settings = {
          city: typeof raw.city === 'string' ? raw.city : shop.city,
          phone: typeof raw.phone === 'string' ? raw.phone : '',
          address: typeof raw.address === 'string' ? raw.address : '',
          tax_classes: s.tax_classes ?? [],
          invoice_prefix: s.invoice_prefix ?? 'INV'
        };
      }
    }
    return {
      ...shop,
      owner,
      counts,
      settings,
      planId: sub?.planId ?? null,
      planName: sub?.planName ?? 'None',
      subscriptionCycle: sub?.cycle ?? null,
      subscriptionStatus: sub?.status ?? null
    };
  }

  // adm-09 (6.50): one SQL aggregate (migration 069) instead of materializing
  // every shop + subscription + plan row on each KPI call.
  async getPlatformKpis(): Promise<{
    total_shops: number;
    approved_shops: number;
    pending_shops: number;
    suspended_shops: number;
    deleted_shops: number;
    active_subscriptions: number;
    mrr_paisa: number;
  }> {
    if (this.dataSource) {
      const rows: Record<string, string | number | null>[] = await this.dataSource.query('SELECT * FROM platform_shop_kpis()');
      const r = rows?.[0] ?? {};
      return {
        total_shops: Number(r.total_shops ?? 0),
        approved_shops: Number(r.approved_shops ?? 0),
        pending_shops: Number(r.pending_shops ?? 0),
        suspended_shops: Number(r.suspended_shops ?? 0),
        deleted_shops: Number(r.deleted_shops ?? 0),
        active_subscriptions: Number(r.active_subscriptions ?? 0),
        mrr_paisa: Number(r.mrr_paisa ?? 0)
      };
    }
    const shops = this.fallbackShops;
    const count = (status: AdminShopRecord['status']) => shops.filter((s) => s.status === status).length;
    return {
      total_shops: shops.length,
      approved_shops: count('approved'),
      pending_shops: count('pending'),
      suspended_shops: count('suspended'),
      deleted_shops: count('deleted'),
      active_subscriptions: 0,
      mrr_paisa: 0
    };
  }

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

  async setStatus(
    id: string,
    status: AdminShopRecord['status'],
    reason?: string | null
  ): Promise<AdminShopRecord> {
    if (this.dataSource) {
      // 013 revokes direct UPDATE on tenants from the app role; lifecycle
      // changes run through the SECURITY DEFINER function from migration 015
      // (reason support added in 022).
      try {
        const raw = await this.dataSource.query(
          'SELECT admin_set_shop_status($1, $2::shop_status, $3) AS shop',
          [id, status, reason ?? null]
        );
        // The driver returns UPDATE ... RETURNING results one level deeper than
        // plain SELECT rows; normalize either shape.
        const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
        const shop = rows?.[0]?.shop as
          | {
              id: string;
              slug: string;
              name: string;
              city: string | null;
              status: string;
              suspended_reason: string | null;
              created_at: string;
            }
          | undefined;
        if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
        return {
          id: shop.id,
          tenantId: shop.id,
          slug: shop.slug,
          name: shop.name,
          city: shop.city ?? '',
          status: shop.status as AdminShopRecord['status'],
          suspendedReason: shop.suspended_reason ?? null,
          createdAt: new Date(shop.created_at).toISOString()
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('SHOP_NOT_FOUND')) throw new HttpException('SHOP_NOT_FOUND', 404);
        // adm-14 review fix: the SQL guard throws INVALID_TRANSITION — the old
        // INVALID_SHOP_TRANSITION check never matched, so invalid lifecycle
        // transitions fell through as bare 500s.
        if (message.includes('INVALID_TRANSITION')) {
          throw new HttpException(
            { code: 'INVALID_TRANSITION', message: 'Shop cannot change status in its current state' },
            409
          );
        }
        throw err;
      }
    }
    const shop = this.fallbackShops.find((s) => s.id === id);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    shop.status = status;
    shop.suspendedReason = status === 'suspended' ? (reason ?? null) : null;
    return shop;
  }

  // Admin billing: subscribe a shop to a plan on its behalf (FR-SUB-002).
  // adm-12: an optional reason is recorded as the retired subscription's
  // cancelReason (admin-reassign) when an effective row is replaced.
  async subscribeShop(
    shopId: string,
    planId: string,
    cycle: 'monthly' | 'yearly',
    reason?: string
  ): Promise<SubscriptionRecord> {
    const shop = await this.findShopById(shopId);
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
    const shop = await this.findShopById(shopId);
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
      const status = message === 'NO_SUBSCRIPTION' ? 404 : message === 'ALREADY_CANCELLED' ? 409 : 500;
      throw new HttpException(message, status);
    }
  }

  // dash-08: platform admin verifies a shop's captured payment, activating
  // the pending subscription (a client-supplied payment_ref was never
  // trusted — SEC-002).
  async verifyShopSubscription(shopId: string): Promise<unknown> {
    const shop = await this.findShopById(shopId);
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

  /**
   * adm-17: contact info for a shop's owner, used by admin decision
   * notifications. role_assignments is RLS fail-closed (migration 031), so the
   * assignment resolves through the SECURITY DEFINER platform_list_staff;
   * users itself has no RLS and is SELECT-granted to the app role (013).
   */
  async getOwnerContact(tenantId: string): Promise<{ phone: string; email: string | null; locale: string } | undefined> {
    if (!this.dataSource) return undefined;
    const rows: { user_id: string }[] = await this.dataSource.query(
      `SELECT user_id::text AS user_id
         FROM platform_list_staff($1::uuid)
        WHERE role = 'owner' AND COALESCE(invite_status, 'active') = 'active'
        LIMIT 1`,
      [tenantId]
    );
    const userId = rows[0]?.user_id;
    if (!userId) return undefined;
    const users: { phone: string; email: string | null; locale: string }[] = await this.dataSource.query(
      'SELECT phone, email, locale FROM users WHERE id = $1::uuid LIMIT 1',
      [userId]
    );
    return users[0];
  }

  /** adm-17: contact info for a report reporter (dispute resolution notifications). */
  async getUserContact(userId: string): Promise<{ phone: string; locale: string } | undefined> {
    if (!this.dataSource) return undefined;
    const rows: { phone: string; locale: string }[] = await this.dataSource.query(
      'SELECT phone, locale FROM users WHERE id = $1::uuid LIMIT 1',
      [userId]
    );
    return rows[0];
  }

  // BR-03: an audited, short-lived JWT scoped to one tenant. The tenant
  // middleware accepts it like a shop token, so support access now works
  // end-to-end (previous implementation returned an unusable token).
  //
  // adm-06: the minted token is never returned to the console — a one-time
  // support CODE is returned instead and exchanged (once) for the token by
  // the dashboard. This keeps the scoped JWT out of the admin DOM and every
  // dashboard tab click a fresh audited session. The code store is in-memory:
  // the API is single-instance (in-process outbox worker and rate limiter);
  // a multi-instance deployment would need a table for these codes.
  private supportCodes = new Map<string, { token: string; expiresAt: number }>();

  /** Store keys are sha256 digests so lookups compare full-length hashes
   *  (timing-safe by construction — no short-circuit string compare). */
  private supportCodeKey(code: string): string {
    return createHash('sha256').update(code).digest('hex');
  }

  openSupportSession(
    shop: AdminShopRecord,
    reason: string,
    actorId = 'admin-support',
    codeTtlMs = 120_000
  ): { code: string; expires_in: number } {
    const scopedToken = this.jwt.sign(
      {
        sub: actorId,
        tenant_id: shop.tenantId,
        role: 'owner',
        scoped: true,
        reason
      },
      { expiresIn: '15m' }
    );
    const code = randomBytes(16).toString('hex');
    this.supportCodes.set(this.supportCodeKey(code), { token: scopedToken, expiresAt: Date.now() + codeTtlMs });
    return { code, expires_in: Math.floor(codeTtlMs / 1000) };
  }

  exchangeSupportCode(code: string): { scoped_token: string; expires_in: number } {
    // Sweep expired entries lazily on every exchange.
    const now = Date.now();
    for (const [k, v] of this.supportCodes) {
      if (v.expiresAt <= now) this.supportCodes.delete(k);
    }
    const entry = this.supportCodes.get(this.supportCodeKey(code));
    if (!entry) {
      throw new HttpException(
        { code: 'SUPPORT_CODE_INVALID', message: 'Invalid or expired support code' },
        400
      );
    }
    this.supportCodes.delete(this.supportCodeKey(code)); // one-time
    return { scoped_token: entry.token, expires_in: 900 };
  }

  async registerShop(input: {
    slug: string;
    name: string;
    city?: string;
    ownerPhone: string;
    ownerName?: string;
    otpCode?: string;
  }): Promise<{ id: string; tenant_id: string; slug: string; name: string; status: string; owner_user_id: string }> {
    const slug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
    if (!slug || slug.length < 3 || slug.length > 30 || !/^[a-z0-9-]{3,30}$/.test(slug)) {
      throw new HttpException({ code: 'INVALID_SLUG', message: 'Valid shop slug (3-30 chars) required' }, 400);
    }
    const normalizedOwnerPhone = normalizePhone(input.ownerPhone);
    if (!normalizedOwnerPhone) {
      throw new HttpException({ code: 'INVALID_PHONE', message: 'Valid owner phone required' }, 400);
    }
    // APIDB-019: prove phone possession via a shop_register OTP before any
    // tenant/owner role is created (mirrors the staff_invite flow); the gate
    // sits above the no-database fallback so both paths are covered.
    // NB: the OTP is consumed BEFORE register_shop runs — a SLUG_TAKEN or DB
    // failure requires a fresh code for the retry, so do not move the consume
    // after the SQL later without reworking the replay story.
    if (!(await this.otp.peekVerify(normalizedOwnerPhone, 'shop_register', input.otpCode ?? ''))) {
      throw new HttpException({ code: 'OTP_INVALID', message: 'Invalid or expired verification code' }, 401);
    }
    await this.otp.consume(normalizedOwnerPhone, 'shop_register');
    if (!this.dataSource) {
      if (this.fallbackShops.some((s) => s.slug === slug)) {
        throw new HttpException({ code: 'SLUG_TAKEN', message: 'Shop slug is already taken' }, 409);
      }
      const id = randomUUID();
      const rec: AdminShopRecord = {
        id,
        tenantId: id,
        slug,
        name: input.name.trim(),
        city: input.city?.trim() ?? '',
        status: 'pending',
        suspendedReason: null,
        createdAt: new Date().toISOString()
      };
      this.fallbackShops.push(rec);
      // adm-19: shop.auto_approve genuinely changes behavior post-registration.
      if ((await this.getPlatformSettingValue('shop.auto_approve')) === 'true') {
        await this.setStatus(id, 'approved').catch(() => undefined);
      }
      return {
        id,
        tenant_id: id,
        slug: rec.slug,
        name: rec.name,
        status: rec.status,
        owner_user_id: randomUUID()
      };
    }
    try {
      const rows: {
        shop: { id?: string; tenant_id?: string; slug: string; name: string; status: string; owner_user_id: string };
      }[] = await this.dataSource.query(
        'SELECT register_shop($1, $2, $3, $4, $5) AS shop',
        [
          slug,
          input.name.trim(),
          normalizedOwnerPhone,
          input.ownerName?.trim() ?? input.name.trim(),
          input.city?.trim() ?? ''
        ]
      );
      const shop = rows[0].shop;
      const tenantId = shop.tenant_id ?? shop.id ?? '';
      let status = shop.status;
      // adm-19: auto-approve newly registered shops when the platform toggle is
      // on. A failed transition degrades to the normal pending queue.
      if ((await this.getPlatformSettingValue('shop.auto_approve')) === 'true') {
        try {
          await this.setStatus(tenantId, 'approved');
          status = 'approved';
        } catch (err) {
          console.error('[admin] auto-approve failed:', err instanceof Error ? err.message : String(err));
        }
      }
      return {
        id: tenantId,
        tenant_id: tenantId,
        slug: shop.slug,
        name: shop.name,
        status,
        owner_user_id: shop.owner_user_id
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('SLUG_TAKEN') || msg.includes('23505')) {
        throw new HttpException({ code: 'SLUG_TAKEN', message: 'Shop slug is already taken' }, 409);
      }
      if (msg.includes('INVALID_SLUG') || msg.includes('23514')) {
        throw new HttpException({ code: 'INVALID_SLUG', message: 'Valid shop slug (3-30 chars) required' }, 400);
      }
      throw err;
    }
  }

  async getShopSettings(tenantId: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      const shop = this.fallbackShops.find((s) => s.tenantId === tenantId);
      if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        status: shop.status,
        settings: { city: shop.city },
        tax_classes: [],
        invoice_prefix: 'INV',
        loyalty_config: DEFAULT_LOYALTY_CONFIG
      };
    }
    const rows: {
      id: string;
      slug: string;
      name: string;
      status: string;
      settings: Record<string, unknown>;
      tax_classes: unknown;
      invoice_prefix: string;
      loyalty_config: unknown;
    }[] = await this.dataSource.query(
      'SELECT id::text AS id, slug, name, status::text AS status, settings, tax_classes, invoice_prefix, loyalty_config FROM tenants WHERE id = $1 AND deleted_at IS NULL',
      [tenantId]
    );
    if (!rows[0]) throw new HttpException('SHOP_NOT_FOUND', 404);
    return { ...rows[0], loyalty_config: parseLoyaltyConfig(rows[0].loyalty_config) };
  }

  async updateShopSettings(tenantId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { name, tax_classes, invoice_prefix, loyalty_config, ...rawSettingsPatch } = patch;
    // F-025: Strip privileged internal fields and validate URLs, invoice_prefix, and tax_classes.
    const FORBIDDEN_KEYS = new Set(['suspended_reason', 'status', 'deleted_at', 'plan_id', '__proto__', 'constructor']);
    const settingsPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawSettingsPatch)) {
      if (!FORBIDDEN_KEYS.has(k)) {
        settingsPatch[k] = v;
      }
    }
    for (const urlKey of ['logo_url', 'banner_url'] as const) {
      const val = settingsPatch[urlKey];
      if (typeof val === 'string' && val.trim().length > 0) {
        if (!/^https?:\/\/[^\s"'<>]+$/i.test(val.trim())) {
          throw new HttpException(
            { code: 'INVALID_MEDIA_URL', message: `${urlKey} must be a valid HTTP or HTTPS URL` },
            400
          );
        }
        settingsPatch[urlKey] = val.trim();
      }
    }
    let cleanInvoicePrefix: string | null = null;
    if (invoice_prefix !== undefined && invoice_prefix !== null) {
      if (typeof invoice_prefix !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(invoice_prefix.trim())) {
        throw new HttpException(
          { code: 'INVALID_INVOICE_PREFIX', message: 'invoice_prefix must be 1-10 alphanumeric characters or hyphens' },
          400
        );
      }
      cleanInvoicePrefix = invoice_prefix.trim().toUpperCase();
    }
    if (tax_classes !== undefined && tax_classes !== null) {
      if (
        !Array.isArray(tax_classes) ||
        tax_classes.some(
          (tc) =>
            !tc ||
            typeof tc !== 'object' ||
            typeof (tc as { code?: unknown }).code !== 'string' ||
            !(tc as { code: string }).code.trim() ||
            typeof (tc as { rate_bps?: unknown }).rate_bps !== 'number' ||
            !Number.isFinite((tc as { rate_bps: number }).rate_bps) ||
            (tc as { rate_bps: number }).rate_bps < 0 ||
            (tc as { rate_bps: number }).rate_bps > 10000
        )
      ) {
        throw new HttpException(
          { code: 'INVALID_TAX_CLASSES', message: 'tax_classes must be an array of { code, rate_bps (0..10000) }' },
          400
        );
      }
    }
    // loy-02: per-tenant loyalty economics (rates, enabled, expiry). Replaces
    // the whole stored object; parseLoyaltyConfig fills missing keys with
    // defaults, so clients must send the complete desired config.
    let cleanLoyaltyConfig: LoyaltyConfig | null = null;
    if (loyalty_config !== undefined && loyalty_config !== null) {
      try {
        cleanLoyaltyConfig = parseLoyaltyConfig(loyalty_config);
      } catch (err) {
        throw new HttpException(
          { code: 'INVALID_LOYALTY_CONFIG', message: err instanceof Error ? err.message : 'invalid loyalty_config' },
          400
        );
      }
    }
    if (!this.dataSource) {
      const shop = this.fallbackShops.find((s) => s.tenantId === tenantId);
      if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
      if (typeof name === 'string' && name.trim()) shop.name = name.trim();
      if (typeof settingsPatch.city === 'string') shop.city = settingsPatch.city;
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        status: shop.status,
        settings: { city: shop.city, ...settingsPatch },
        tax_classes: tax_classes ?? [],
        invoice_prefix: cleanInvoicePrefix ?? 'INV',
        // loy-02: validated but not persisted — the no-DB fallback only
        // persists name/city today.
        loyalty_config: cleanLoyaltyConfig ?? DEFAULT_LOYALTY_CONFIG
      };
    }
    const rows: { shop: Record<string, unknown> }[] = await this.dataSource.query(
      'SELECT update_shop_settings($1::uuid, $2, $3::jsonb, $4::jsonb, $5, $6::jsonb) AS shop',
      [
        tenantId,
        typeof name === 'string' ? name.trim() : null,
        JSON.stringify(settingsPatch),
        tax_classes !== undefined ? JSON.stringify(tax_classes) : null,
        cleanInvoicePrefix,
        cleanLoyaltyConfig ? JSON.stringify(cleanLoyaltyConfig) : null
      ]
    );
    if (!rows[0]?.shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    return { ...rows[0].shop, loyalty_config: parseLoyaltyConfig(rows[0].shop.loyalty_config) };
  }

  // E3 onboarding checklist: read-only rollup of the four setup steps.
  // Profile/tax come from the tenant row (via getShopSettings, which also
  // raises 404 for unknown tenants); zones and catalog come from the
  // tenant-scoped repository seams (RLS active in DB mode).
  async getOnboarding(tenantId: string): Promise<OnboardingSummary> {
    const shop = await this.getShopSettings(tenantId);
    const settings = (shop.settings ?? {}) as Record<string, unknown>;
    const [zones, products] = await Promise.all([
      this.shipping.listZones(tenantId, true),
      // Existence probe: one page of one product, any status.
      this.catalog.listProducts(tenantId, { page: 1, pageSize: 1 })
    ]);
    return buildOnboardingSummary({
      city: settings.city,
      phone: settings.phone,
      taxClasses: shop.tax_classes,
      activeZoneCount: zones.length,
      productCount: products.data.length
    });
  }

  async retryOutbox(id: string): Promise<{ retried: boolean }> {
    if (!this.dataSource) return { retried: true };
    const rows: { ok: boolean }[] = await this.dataSource.query(
      'SELECT outbox_retry($1::uuid) AS ok',
      [id]
    );
    if (!rows[0]?.ok) {
      throw new HttpException({ code: 'OUTBOX_NOT_FOUND', message: 'Outbox event not found' }, 404);
    }
    return { retried: true };
  }

  // Outbox observability (migration 021): cross-tenant reads through SECURITY
  // DEFINER functions so the platform admin sees the whole delivery queue.
  async outboxStats(): Promise<{ status: string; n: number }[]> {
    if (!this.dataSource) return [];
    const rows: { status: string; n: string }[] = await this.dataSource.query(
      'SELECT status, n::bigint AS n FROM outbox_stats()'
    );
    return rows.map((r) => ({ status: r.status, n: Number(r.n) }));
  }

  async outboxRecent(limit = 50): Promise<Record<string, unknown>[]> {
    if (!this.dataSource) return [];
    return this.dataSource.query('SELECT * FROM outbox_recent($1)', [limit]);
  }

  async outboxStuck(olderThanMinutes = 5): Promise<number> {
    if (!this.dataSource) return 0;
    const rows: { n: string }[] = await this.dataSource.query('SELECT outbox_stuck($1) AS n', [olderThanMinutes]);
    return Number(rows?.[0]?.n ?? 0);
  }

  /**
   * DB-019 nightly retention pass: terminal outbox rows (done 7d, failed
   * 90d), read notifications 12m (SRS §7.3) and audit_log rows past the
   * BR-03 2-year window. SECURITY DEFINER pruners — the app role has no
   * DELETE grants on outbox_events (013, 019) or audit_log (013).
   */
  async runRetentionPass(): Promise<{ outbox: number; notifications: number; audit: number }> {
    if (!this.dataSource) return { outbox: 0, notifications: 0, audit: 0 };
    const outbox = await this.dataSource.query('SELECT prune_outbox_events() AS n');
    const notifications = await this.dataSource.query('SELECT prune_read_notifications() AS n');
    // adm-19 (6.48): the audit window is a typed platform setting. The default
    // (730 days) preserves the BR-03 two-year rule from migration 058.
    const days = this.parseRetentionDays(await this.getPlatformSettingValue('audit.retention_days'));
    const audit = await this.dataSource.query('SELECT prune_audit_log(make_interval(days => $1)) AS n', [days]);
    return {
      outbox: Number(outbox?.[0]?.n ?? 0),
      notifications: Number(notifications?.[0]?.n ?? 0),
      audit: Number(audit?.[0]?.n ?? 0)
    };
  }

  private parseRetentionDays(raw: string): number {
    const n = Number.parseInt(raw, 10);
    return Number.isInteger(n) && n >= 30 && n <= 3650 ? n : 730;
  }

  // ---- E14: platform settings (masked secrets) ----

  private resolveActorId(actor: string): string | null {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)) return actor;
    // Dev-admin identities ('admin-1') map to the seeded platform admin user.
    if (actor.startsWith('admin')) return '00000000-0000-4000-8000-000000000001';
    return null;
  }

  /**
   * adm-19 (6.48): effective value of a typed platform setting. A missing row
   * (or an empty stored value) resolves to the schema default. Never throws —
   * consumers degrade to defaults if the settings table hiccups.
   */
  async getPlatformSettingValue(key: string): Promise<string> {
    if (!this.dataSource) return platformSettingDefault(key) ?? '';
    try {
      const rows: { value: string }[] = await this.dataSource.query(
        'SELECT value FROM platform_settings WHERE key = $1 LIMIT 1',
        [key]
      );
      return resolvePlatformSettingValue(key, rows?.[0]?.value);
    } catch {
      return platformSettingDefault(key) ?? '';
    }
  }

  // Schema rows first (set or default), then any legacy DB-only keys marked
  // read-only. Raw values are exposed only for typed boolean/integer controls;
  // string/URL values stay write-only (masked preview).
  async listPlatformSettings(): Promise<PlatformSettingRow[]> {
    const stored = new Map<string, string>();
    if (this.dataSource) {
      const rows: { key: string; value: string }[] = await this.dataSource.query(
        'SELECT key, value FROM platform_settings ORDER BY key ASC'
      );
      for (const r of rows) stored.set(r.key, String(r.value));
    }
    const out: PlatformSettingRow[] = [];
    for (const [key, def] of Object.entries(PLATFORM_SETTINGS_SCHEMA)) {
      const isSet = stored.has(key);
      const raw = isSet ? (stored.get(key) as string) : def.default;
      const row: PlatformSettingRow = {
        key,
        set: isSet,
        preview: maskSecretValue(raw),
        type: def.type,
        reserved: def.reserved === true,
        source: 'schema',
        doc: def.doc
      };
      if (!def.reserved && !def.secret && (def.type === 'boolean' || def.type === 'integer')) {
        row.value = raw;
      }
      out.push(row);
    }
    for (const [key, raw] of stored) {
      if (PLATFORM_SETTINGS_SCHEMA[key]) continue;
      out.push({ key, set: true, preview: maskSecretValue(raw), source: 'legacy', legacy: true });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async setPlatformSetting(
    key: string,
    value: string,
    actor: string
  ): Promise<{ key: string; set: boolean; preview: string }> {
    // adm-19: type/enum/bounds validation and unknown/secret/reserved rejection
    // happen BEFORE the upsert (the DTO only guards the key shape and length).
    const validation = validatePlatformSetting(key, value);
    if (!validation.ok) {
      throw new HttpException({ code: validation.code, message: validation.message }, 400);
    }
    const normalized = validation.value ?? value;
    if (!this.dataSource) {
      return { key, set: true, preview: maskSecretValue(normalized) };
    }
    await this.dataSource.query(
      `INSERT INTO platform_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [key, normalized, this.resolveActorId(actor)]
    );
    return { key, set: true, preview: maskSecretValue(normalized) };
  }

  // ---- adm-15 (6.46): streamed audit CSV (full filtered range) ----

  private static readonly AUDIT_CSV_COLUMNS: ExportColumn[] = [
    { key: 'at', label: 'at' },
    { key: 'actor', label: 'actor' },
    { key: 'tenant_id', label: 'tenant_id' },
    { key: 'action', label: 'action' },
    { key: 'resource', label: 'resource' },
    { key: 'reason', label: 'reason' }
  ];

  /**
   * adm-15: pre-count the filtered range, reject past the export cap, then
   * stream every row in keyset pages with the byte-identical header row and a
   * `TOTAL,<n>` footer.
   */
  async auditCsvStream(filters: AuditListFilters): Promise<{ total: number; lines: AsyncIterable<string> }> {
    const total = await this.audit.count(filters);
    const cap = exportRowCap();
    if (total > cap) {
      throw new HttpException(
        {
          code: 'REPORT_TOO_LARGE',
          message: `Audit log has ${total} rows; the export limit is ${cap}. Narrow the filters.`
        },
        400
      );
    }
    return { total, lines: this.buildAuditCsvLines(filters, total) };
  }

  private async *buildAuditCsvLines(filters: AuditListFilters, total: number): AsyncIterable<string> {
    yield* csvLines(AdminService.AUDIT_CSV_COLUMNS, this.auditCsvRows(filters));
    yield 'TOTAL,' + total + '\r\n';
  }

  private async *auditCsvRows(filters: AuditListFilters): AsyncIterable<Record<string, string>> {
    let cursor: string | null = null;
    do {
      const page = await this.audit.listPage(filters, 500, cursor ?? undefined);
      for (const r of page.rows as AuditEntry[]) {
        yield {
          at: r.at,
          actor: r.actor ?? '',
          tenant_id: r.tenantId ?? '',
          action: r.action,
          resource: r.resource,
          reason: r.reason ?? ''
        };
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

  // ---- E14: platform user management ----

  private static readonly ROLE_ORDER = ['owner', 'staff', 'admin', 'customer'];

  private static shapeUserRow(r: Record<string, unknown>): Record<string, unknown> {
    const rawTenants = Array.isArray(r.tenants) ? (r.tenants as Record<string, unknown>[]) : [];
    const tenants = rawTenants
      .map((t) => ({ tenantId: t.tenantId, tenantName: t.tenantName, role: t.role }))
      .sort(
        (a, b) =>
          AdminService.ROLE_ORDER.indexOf(String(a.role)) - AdminService.ROLE_ORDER.indexOf(String(b.role))
      );
    return {
      id: r.id,
      phone: r.phone,
      email: r.email ?? null,
      name: r.name,
      status: r.status,
      locale: r.locale,
      createdAt: new Date(String(r.created_at)).toISOString(),
      tenants
    };
  }

  async listUsers(
    search: string,
    page: number,
    pageSize: number
  ): Promise<{ data: Record<string, unknown>[]; meta: { page: number; page_size: number; total: number } }> {
    if (!this.dataSource) return { data: [], meta: { page, page_size: pageSize, total: 0 } };
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT id::text AS id, phone, email, name, status, locale,
              created_at::text AS created_at, tenants
         FROM platform_admin_users($1, $2, $3)`,
      [search, pageSize, (page - 1) * pageSize]
    );
    const countRows: { total: number }[] = await this.dataSource.query(
      'SELECT platform_admin_users_count($1)::int AS total',
      [search]
    );
    return {
      data: rows.map((r) => AdminService.shapeUserRow(r)),
      meta: { page, page_size: pageSize, total: Number(countRows?.[0]?.total ?? 0) }
    };
  }

  async getUserById(userId: string): Promise<Record<string, unknown> | undefined> {
    if (!this.dataSource) return undefined;
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT id::text AS id, phone, email, name, status, locale,
              created_at::text AS created_at, tenants
         FROM platform_admin_user($1::uuid)`,
      [userId]
    );
    if (!rows[0]) return undefined;
    return AdminService.shapeUserRow(rows[0]);
  }

  async setUserStatus(userId: string, status: 'active' | 'blocked'): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException({ code: 'USER_NOT_FOUND', message: 'User not found' }, 404);
    const raw = await this.dataSource.query(
      `UPDATE users SET status = $2::user_status, updated_at = now()
        WHERE id = $1::uuid
        RETURNING id::text AS id`,
      [userId, status]
    );
    // UPDATE ... RETURNING rows come back one level deeper (admin pattern).
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    if (!rows?.[0]) {
      throw new HttpException({ code: 'USER_NOT_FOUND', message: 'User not found' }, 404);
    }
    if (status === 'blocked') {
      // adm-04: revoke every refresh session for this user (mirrors
      // AuthService.setUserStatus at auth.service.ts:420-447) so a blocked
      // admin cannot mint new access tokens via /auth/refresh.
      await this.auth.revokeRefreshToken(undefined, userId);
    }
    const user = await this.getUserById(userId);
    if (!user) throw new HttpException({ code: 'USER_NOT_FOUND', message: 'User not found' }, 404);
    return user;
  }

  // ---- E14 (CM-076/CM-077): dispute & moderation queue ----

  async listReports(
    filters: { kind?: 'dispute' | 'content'; status?: 'open' | 'resolved' | 'dismissed' },
    page: number,
    pageSize: number
  ): Promise<{
    data: {
      id: string;
      tenantId: string | null;
      tenantName: string | null;
      kind: string;
      targetType: string;
      targetId: string;
      reason: string;
      status: string;
      resolution: string | null;
      outcome: string | null;
      remedyPaisa: number | null;
      reporterName: string | null;
      reporterPhone: string | null;
      createdAt: string;
      resolvedAt: string | null;
    }[];
    meta: { page: number; page_size: number; total: number };
  }> {
    if (!this.dataSource) return { data: [], meta: { page, page_size: pageSize, total: 0 } };
    const kind = filters.kind ?? null;
    const status = filters.status ?? null;
    const rows: {
      id: string;
      tenantId: string | null;
      tenantName: string | null;
      kind: string;
      targetType: string;
      targetId: string;
      reason: string;
      status: string;
      resolution: string | null;
      outcome: string | null;
      remedyPaisa: number | null;
      reporterName: string | null;
      reporterPhone: string | null;
      createdAt: Date | string;
      resolvedAt: Date | string | null;
    }[] = await this.dataSource.query(
      `SELECT r.id::text AS id,
              r.tenant_id::text AS "tenantId",
              t.name AS "tenantName",
              r.kind,
              r.target_type AS "targetType",
              r.target_id AS "targetId",
              r.reason,
              r.status::text AS status,
              r.resolution,
              r.outcome,
              r.remedy_paisa AS "remedyPaisa",
              u.name AS "reporterName",
              COALESCE(r.reporter_phone, u.phone) AS "reporterPhone",
              r.created_at AS "createdAt",
              r.resolved_at AS "resolvedAt"
         FROM reports r
         LEFT JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN users u ON u.id = r.reporter_user_id
        WHERE ($1::text IS NULL OR r.kind = $1)
          AND ($2::text IS NULL OR r.status::text = $2)
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $3 OFFSET $4`,
      [kind, status, pageSize, (page - 1) * pageSize]
    );
    const countRows: { total: number }[] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS total
         FROM reports r
        WHERE ($1::text IS NULL OR r.kind = $1)
          AND ($2::text IS NULL OR r.status::text = $2)`,
      [kind, status]
    );
    return {
      data: rows.map((r) => ({
        ...r,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date(0).toISOString(),
        resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null
      })),
      meta: { page, page_size: pageSize, total: Number(countRows?.[0]?.total ?? 0) }
    };
  }

  async resolveReport(
    reportId: string,
    action: 'resolve' | 'dismiss',
    resolution: string | null,
    actor: string,
    ruling?: 'ruled_buyer' | 'ruled_shop' | null
  ): Promise<{
    id: string;
    tenantId: string | null;
    status: string;
    resolution: string | null;
    resolvedAt: string | null;
    reporterUserId: string | null;
    targetId: string;
    outcome: string | null;
  }> {
    if (!this.dataSource) {
      throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    }
    const cleanResolution = resolution ? resolution.trim() : null;
    // The enum values are 'resolved'/'dismissed' while the API actions are
    // 'resolve'/'dismiss' — map before the parameterized enum cast.
    const nextStatus = action === 'resolve' ? 'resolved' : 'dismissed';
    // Guarded update: the status = 'open' predicate makes resolution idempotent
    // at the database level, so concurrent resolves cannot double-fire.
    const raw = await this.dataSource.query(
      `UPDATE reports
          SET status = $2::report_status,
              resolution = $3,
              resolved_at = now(),
              resolved_by = $4,
              outcome = COALESCE($5, CASE WHEN $2::report_status = 'resolved' THEN 'resolved' ELSE 'dismissed' END)
        WHERE id = $1::uuid AND status = 'open'
        RETURNING id::text AS id, tenant_id::text AS "tenantId", status::text AS status,
                  resolution, outcome, resolved_at AS "resolvedAt",
                  reporter_user_id::text AS "reporterUserId", target_id AS "targetId"`,
      [reportId, nextStatus, cleanResolution, this.resolveActorId(actor), ruling ?? null]
    );
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    const row = rows?.[0];
    if (!row) {
      const existing: { status: string }[] = await this.dataSource.query(
        'SELECT status::text AS status FROM reports WHERE id = $1::uuid LIMIT 1',
        [reportId]
      );
      if (existing.length === 0) {
        throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      }
      throw new HttpException(
        { code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' },
        409
      );
    }
    // adm-16: a ruling notifies the order's customer (best-effort).
    if (ruling && row.tenantId) {
      try {
        const t = await this.dataSource.query('SELECT platform_report_target($1::uuid) AS target', [reportId]);
        const tRows = Array.isArray(t?.[0]) ? t[0] : t;
        const target = tRows?.[0]?.target as { order?: { number?: string; customerSnapshot?: { phone?: string } } } | null;
        const phone = target?.order?.customerSnapshot?.phone;
        if (phone) {
          await this.notifications.send({
            tenantId: row.tenantId,
            channel: 'sms',
            template: 'dispute_ruling',
            recipient: phone,
            payload: { order: target?.order?.number ?? '', resolution: cleanResolution ?? ruling }
          });
        }
      } catch {
        // Notification is best-effort; the resolution is already committed.
      }
    }
    return {
      id: row.id,
      tenantId: row.tenantId ?? null,
      status: row.status,
      resolution: row.resolution ?? null,
      resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
      reporterUserId: row.reporterUserId ?? null,
      targetId: row.targetId,
      outcome: row.outcome ?? null
    };
  }

  // ---- adm-16: case detail + remedies + moderation + bulk ----

  async getReportDetail(reportId: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT r.id::text AS id, r.tenant_id::text AS "tenantId", t.name AS "tenantName",
              r.kind, r.target_type AS "targetType", r.target_id AS "targetId", r.reason,
              r.status::text AS status, r.resolution, r.outcome,
              r.remedy_paisa AS "remedyPaisa",
              COALESCE(r.reporter_phone, u.phone) AS "reporterPhone",
              u.name AS "reporterName", rb.name AS "resolvedByName",
              r.created_at AS "createdAt", r.resolved_at AS "resolvedAt"
         FROM reports r
         LEFT JOIN tenants t ON t.id = r.tenant_id
         LEFT JOIN users u ON u.id = r.reporter_user_id
         LEFT JOIN users rb ON rb.id = r.resolved_by
        WHERE r.id = $1::uuid
        LIMIT 1`,
      [reportId]
    );
    if (!rows[0]) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    const [targetRows, history] = await Promise.all([
      this.dataSource.query('SELECT platform_report_target($1::uuid) AS target', [reportId]),
      this.dataSource.query(
        `SELECT created_at AS at, actor, action, reason, after
           FROM audit_log WHERE resource = $1 ORDER BY created_at ASC`,
        ['report/' + reportId]
      )
    ]);
    const tNorm = Array.isArray(targetRows?.[0]) ? targetRows[0] : targetRows;
    return { ...rows[0], target: tNorm?.[0]?.target ?? null, history };
  }

  async remedyReport(
    reportId: string,
    action: 'refund' | 'cancel',
    amountPaisa: number | null,
    note: string | null,
    actor: string
  ): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    const cleanNote = note?.trim() ? note.trim() : null;
    const actorUuid = this.resolveActorId(actor);
    if (action === 'refund') {
      if (amountPaisa === null || !Number.isInteger(amountPaisa) || amountPaisa <= 0) {
        throw new HttpException({ code: 'INVALID_AMOUNT', message: 'amount_paisa must be a positive integer' }, 400);
      }
      return this.refundDispute(reportId, amountPaisa, cleanNote, actorUuid);
    }
    return this.cancelDispute(reportId, cleanNote, actorUuid);
  }

  /** Lock both rows the same way returns do; everything commits atomically. */
  private async lockReportTarget(
    em: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    reportId: string
  ): Promise<{ id: string; tenantId: string; kind: string; targetType: string; targetId: string; status: string }> {
    const raw = await em.query(
      `SELECT r.id::text AS id, r.tenant_id::text AS "tenantId", r.kind, r.target_type AS "targetType",
              r.target_id AS "targetId", r.status::text AS status
         FROM reports r WHERE r.id = $1::uuid FOR UPDATE`,
      [reportId]
    );
    const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
    const report = (rows as Record<string, unknown>[])?.[0] as { id: string; tenantId: string; kind: string; targetType: string; targetId: string; status: string } | undefined;
    if (!report) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
    if (report.status !== 'open') throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' }, 409);
    if (report.kind !== 'dispute' || report.targetType !== 'order') {
      throw new HttpException({ code: 'NOT_A_DISPUTE', message: 'Only open order disputes can be remedied' }, 409);
    }
    return report;
  }

  private async refundDispute(reportId: string, amountPaisa: number, note: string | null, actorUuid: string | null): Promise<Record<string, unknown>> {
    return withTx(this.dataSource!, async (em) => {
      const report = await this.lockReportTarget(em, reportId);
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', report.tenantId]);
      const oRaw = await em.query(
        `SELECT o.id::text AS id, o.number, o.paid_paisa AS "paidPaisa", o.status::text AS status,
                o.customer_snapshot AS "customerSnapshot",
                COALESCE(o.loyalty_redeemed_paisa, 0) AS "loyaltyRedeemedPaisa"
           FROM orders o WHERE o.tenant_id = $1::uuid AND o.number = $2 FOR UPDATE`,
        [report.tenantId, report.targetId]
      );
      const oRows = Array.isArray((oRaw as unknown[])?.[0]) ? (oRaw as unknown[])[0] : oRaw;
      const order = (oRows as Record<string, unknown>[])?.[0] as {
        id: string; number: string; paidPaisa: string | number; customerSnapshot: { phone?: string };
        loyaltyRedeemedPaisa: string | number;
      } | undefined;
      if (!order) throw new HttpException({ code: 'ORDER_NOT_FOUND', message: 'Disputed order not found' }, 404);
      const paid = Number(order.paidPaisa ?? 0);
      if (paid <= 0) throw new HttpException({ code: 'NOTHING_TO_REFUND', message: 'Order has no collected payment to refund' }, 409);
      const refundPaisa = Math.min(amountPaisa, paid); // cap at collected, same rule as returns
      const saleInvoice = await this.ordersRepo.findInvoiceByOrder(report.tenantId, order.id);
      const cnNumber = await this.ordersRepo.nextNumber(report.tenantId, 'CN');
      await this.ordersRepo.addCreditNote({
        id: randomUUID(), tenantId: report.tenantId, orderId: order.id, number: cnNumber,
        invoiceNumber: saleInvoice?.number ?? order.number, amountPaisa: refundPaisa,
        refundMethod: 'original', createdAt: new Date().toISOString()
      });
      await this.ordersRepo.setPaidPaisa(report.tenantId, order.id, Math.max(0, paid - refundPaisa));
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        await this.customersRepo.reverseOnRefund(report.tenantId, phone, refundPaisa);
        const points = Math.floor(refundPaisa / EARN_DIVISOR_PAISA);
        if (points > 0) await this.loyaltyRepo.clawback(report.tenantId, phone, points, 'dispute_refund', order.id);
        // loy-01 parity with the returns service: a FULL refund reverses the
        // points redeemed on the order too (review fix — the plan omitted it).
        if (refundPaisa >= paid) {
          const redeemedPaisa = Number(order.loyaltyRedeemedPaisa ?? 0);
          if (redeemedPaisa > 0) {
            const cfg = await this.loyaltyRepo.getConfig(report.tenantId);
            await this.loyaltyRepo.redeemReversal(
              report.tenantId,
              phone,
              Math.floor(redeemedPaisa / cfg.paisaPerPoint),
              order.id
            );
          }
        }
      }
      await em.query(
        `UPDATE orders SET timeline = COALESCE(timeline, '[]'::jsonb) || $3::jsonb, updated_at = now()
          WHERE id = $1::uuid AND tenant_id = $2::uuid`,
        [order.id, report.tenantId, JSON.stringify([{ status: 'dispute_refund', at: new Date().toISOString(), by: actorUuid ?? undefined, amountPaisa: refundPaisa, note }])]
      );
      const resolution = note ?? 'Dispute refund of ' + refundPaisa + ' paisa';
      const updRaw = await em.query(
        `UPDATE reports SET status = 'resolved', outcome = 'refunded', remedy_paisa = $2,
                resolution = $3, resolved_by = $4, resolved_at = now()
          WHERE id = $1::uuid AND status = 'open' RETURNING tenant_id::text AS "tenantId"`,
        [reportId, refundPaisa, resolution, actorUuid]
      );
      const updRows = Array.isArray((updRaw as unknown[])?.[0]) ? (updRaw as unknown[])[0] : updRaw;
      if (!(updRows as Record<string, unknown>[])?.[0]) {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report was resolved concurrently' }, 409);
      }
      if (phone) {
        const payload = { order: order.number, amount: (refundPaisa / 100).toFixed(2) + ' PKR' };
        await this.notifications.send({ tenantId: report.tenantId, channel: 'sms', template: 'dispute_refunded', recipient: phone, payload });
        await this.notifications.send({ tenantId: report.tenantId, channel: 'in_app', template: 'dispute_refunded', recipient: phone, payload });
      }
      return { id: reportId, tenantId: report.tenantId, status: 'resolved', outcome: 'refunded', remedyPaisa: refundPaisa, resolution };
    });
  }

  private async cancelDispute(reportId: string, note: string | null, actorUuid: string | null): Promise<Record<string, unknown>> {
    return withTx(this.dataSource!, async (em) => {
      const report = await this.lockReportTarget(em, reportId);
      // adm-16 review fix: orders carries fail-closed RLS — the admin JWT has
      // no tenant claim, so the GUC must be set before any order read.
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', report.tenantId]);
      const oRaw = await em.query(
        `SELECT o.id::text AS id, o.number, o.customer_snapshot AS "customerSnapshot"
           FROM orders o WHERE o.tenant_id = $1::uuid AND o.number = $2 LIMIT 1`,
        [report.tenantId, report.targetId]
      );
      const oRows = Array.isArray((oRaw as unknown[])?.[0]) ? (oRaw as unknown[])[0] : oRaw;
      const order = (oRows as Record<string, unknown>[])?.[0] as { id: string; number: string; customerSnapshot: { phone?: string } } | undefined;
      if (!order) throw new HttpException({ code: 'ORDER_NOT_FOUND', message: 'Disputed order not found' }, 404);
      try {
        // Reuses the battle-tested cancel: guarded transition + atomic stock
        // restore + spend/loyalty reversal (OrdersService.cancel).
        await this.ordersService.cancel(report.tenantId, order.id, note ?? 'Cancelled via dispute case ' + reportId, actorUuid ?? 'admin');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('INVALID_TRANSITION')) {
          throw new HttpException({ code: 'INVALID_TRANSITION', message: 'Order cannot be cancelled in its current state' }, 409);
        }
        throw err;
      }
      const phone = order.customerSnapshot?.phone;
      if (phone) {
        await this.notifications.send({ tenantId: report.tenantId, channel: 'sms', template: 'order_cancelled', recipient: phone, payload: { order: order.number } });
      }
      const resolution = note ?? 'Order cancelled via dispute case';
      const updRaw = await em.query(
        `UPDATE reports SET status = 'resolved', outcome = 'cancelled', resolution = $2, resolved_by = $3, resolved_at = now()
          WHERE id = $1::uuid AND status = 'open' RETURNING tenant_id::text AS "tenantId"`,
        [reportId, resolution, actorUuid]
      );
      const updRows = Array.isArray((updRaw as unknown[])?.[0]) ? (updRaw as unknown[])[0] : updRaw;
      if (!(updRows as Record<string, unknown>[])?.[0]) {
        throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report was resolved concurrently' }, 409);
      }
      return { id: reportId, tenantId: report.tenantId, status: 'resolved', outcome: 'cancelled', resolution };
    });
  }

  async moderateReport(reportId: string, action: 'approve' | 'remove' | 'ban', note: string | null, actor: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    try {
      const raw = await this.dataSource.query(
        'SELECT platform_moderate_target($1::uuid, $2, $3, $4) AS result',
        [reportId, action, this.resolveActorId(actor), note?.trim() || null]
      );
      const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
      const result = (rows as Record<string, unknown>[])?.[0]?.result as { id?: string; outcome?: string; tenantId?: string | null; targetType?: string; targetId?: string; blockedOwner?: string | null } | undefined;
      if (!result?.id) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      // adm-04 parity: a banned owner's refresh sessions are revoked so a
      // blocked account cannot mint new access tokens.
      if (result.blockedOwner) await this.auth.revokeRefreshToken(undefined, result.blockedOwner);
      // adm-16 review fix: expose the owner-block outcome to the caller.
      return { id: result.id, outcome: result.outcome, tenantId: result.tenantId ?? null, targetType: result.targetType, targetId: result.targetId, blockedOwner: result.blockedOwner ?? null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('REPORT_NOT_FOUND')) throw new HttpException({ code: 'REPORT_NOT_FOUND', message: 'Report not found' }, 404);
      if (message.includes('ALREADY_RESOLVED')) throw new HttpException({ code: 'ALREADY_RESOLVED', message: 'Report is already resolved or dismissed' }, 409);
      if (message.includes('NOT_CONTENT_REPORT')) throw new HttpException({ code: 'NOT_CONTENT_REPORT', message: 'Only content reports can be moderated' }, 409);
      if (message.includes('TARGET_NOT_FOUND')) throw new HttpException({ code: 'TARGET_NOT_FOUND', message: 'Reported target no longer exists' }, 404);
      if (message.includes('INVALID_MODERATION_ACTION')) throw new HttpException({ code: 'INVALID_MODERATION_ACTION', message: 'Action must be approve, remove or ban' }, 400);
      if (message.includes('INVALID_TRANSITION')) throw new HttpException({ code: 'INVALID_TRANSITION', message: 'Shop cannot change status in its current state' }, 409);
      throw err;
    }
  }

  async bulkReports(ids: string[], action: 'resolve' | 'dismiss' | 'approve' | 'remove' | 'ban', resolution: string | null, actor: string): Promise<{ results: { id: string; ok: boolean; code?: string }[] }> {
    if (!this.dataSource) throw new HttpException('DATABASE_UNAVAILABLE', 503);
    try {
      const raw = await this.dataSource.query(
        'SELECT id::text AS id, ok, code FROM platform_reports_bulk($1::uuid[], $2, $3, $4)',
        [ids, action, resolution?.trim() || null, this.resolveActorId(actor)]
      );
      const rows = Array.isArray((raw as unknown[])?.[0]) ? (raw as unknown[])[0] : raw;
      return { results: ((rows as { id: string; ok: boolean; code: string }[]) ?? []).map((r) => ({ id: r.id, ok: Boolean(r.ok), code: r.ok ? undefined : r.code })) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('BULK_LIMIT_EXCEEDED')) throw new HttpException({ code: 'BULK_LIMIT_EXCEEDED', message: 'Bulk actions accept 1-100 report ids' }, 400);
      if (message.includes('INVALID_BULK_ACTION')) throw new HttpException({ code: 'INVALID_BULK_ACTION', message: 'Invalid bulk action' }, 400);
      throw err;
    }
  }

  /** RFC-4180 CSV of the audit log (BR-03 export; values escaped). */
  buildAuditCsv(
    rows: { at: string; actor?: string | null; tenantId?: string | null; action: string; resource: string; reason?: string | null }[]
  ): string {
    const field = (v: string): string => {
      // CSV formula-injection guard (cycle-1 hardening): neutralize cells
      // that spreadsheet apps would otherwise execute as formulas.
      const safe = v.length > 0 && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
      return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    };
    const lines = ['at,actor,tenant_id,action,resource,reason'];
    for (const r of rows) {
      lines.push([r.at, r.actor ?? '', r.tenantId ?? '', r.action, r.resource, r.reason ?? ''].map(field).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /**
   * E1 dunning pass: trial/active subscriptions past their period end move
   * to 'dunning'; dunning subscriptions past 3 overdue days are suspended.
   * Runs inside the SECURITY DEFINER platform_run_dunning() (subscriptions
   * is RLS fail-closed since migration 033).
   */
  async runDunning(): Promise<{ dunning: number; suspended: number }> {
    if (!this.dataSource) return { dunning: 0, suspended: 0 };
    const rows: { dunning: number; suspended: number }[] = await this.dataSource.query(
      'SELECT * FROM platform_run_dunning()'
    );
    return {
      dunning: Number(rows?.[0]?.dunning ?? 0),
      suspended: Number(rows?.[0]?.suspended ?? 0)
    };
  }
}
