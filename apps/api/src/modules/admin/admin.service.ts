import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { BillingRepository, type SubscriptionRecord } from '../billing/billing.repository';
import { CatalogRepository } from '../catalog/catalog.repository';
import { ShippingRepository } from '../shipping/shipping.repository';
import { AuthService } from '../auth/auth.service';
import { buildOnboardingSummary, OnboardingSummary } from './onboarding.util';
import { maskSecretValue } from './settings.util';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyConfig, parseLoyaltyConfig } from '../loyalty/loyalty.repository';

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
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private async loadShops(includeDeleted = false): Promise<AdminShopRecord[]> {
    if (!this.dataSource) {
      return includeDeleted ? this.fallbackShops : this.fallbackShops.filter((s) => s.status !== 'deleted');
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
       ${includeDeleted ? '' : 'WHERE deleted_at IS NULL'}
       ORDER BY created_at ASC`
    );
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.id,
      slug: r.slug,
      name: r.name,
      city: r.city ?? '',
      status: r.status as AdminShopRecord['status'],
      suspendedReason: r.suspended_reason ?? null,
      createdAt: new Date(r.created_at).toISOString()
    }));
  }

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

  async listShops(includeDeleted = false): Promise<
    (AdminShopRecord & {
      planId: string | null;
      planName: string;
      subscriptionCycle: 'monthly' | 'yearly' | null;
      subscriptionStatus: string | null;
      mrrPaisa: number;
    })[]
  > {
    const [shops, subs, plans] = await Promise.all([
      this.loadShops(includeDeleted),
      this.billing.listSubscriptions(),
      this.billing.listPlans()
    ]);
    const planMap = new Map(plans.map((p) => [p.id, p]));
    return shops.map((s) => {
      const sub = subs.find((item) => item.tenantId === s.tenantId);
      const plan = sub ? planMap.get(sub.planId) : undefined;
      // F-070: Only active subscriptions on approved shops contribute to MRR (exclude trial/dunning/suspended).
      const mrrPaisa =
        s.status === 'approved' && sub?.status === 'active' && plan
          ? sub.cycle === 'yearly'
            ? Math.round(plan.yearlyPricePaisa / 12)
            : plan.monthlyPricePaisa
          : 0;
      return {
        ...s,
        planId: sub?.planId ?? null,
        planName: sub?.planName ?? 'None',
        subscriptionCycle: sub?.cycle ?? null,
        subscriptionStatus: sub?.status ?? null,
        mrrPaisa
      };
    });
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

  async getPlatformKpis(): Promise<{
    total_shops: number;
    approved_shops: number;
    pending_shops: number;
    suspended_shops: number;
    deleted_shops: number;
    active_subscriptions: number;
    mrr_paisa: number;
  }> {
    const shops = await this.listShops(true);
    let approved = 0;
    let pending = 0;
    let suspended = 0;
    let deleted = 0;
    let activeSubs = 0;
    let mrrPaisa = 0;
    for (const s of shops) {
      if (s.status === 'approved') approved++;
      else if (s.status === 'pending') pending++;
      else if (s.status === 'suspended') suspended++;
      else if (s.status === 'deleted') deleted++;
      if (s.subscriptionStatus === 'active') activeSubs++;
      mrrPaisa += s.mrrPaisa;
    }
    return {
      total_shops: shops.length,
      approved_shops: approved,
      pending_shops: pending,
      suspended_shops: suspended,
      deleted_shops: deleted,
      active_subscriptions: activeSubs,
      mrr_paisa: mrrPaisa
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
        if (message.includes('INVALID_SHOP_TRANSITION')) {
          throw new HttpException({ code: 'INVALID_SHOP_TRANSITION', message }, 409);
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
  async subscribeShop(
    shopId: string,
    planId: string,
    cycle: 'monthly' | 'yearly'
  ): Promise<SubscriptionRecord> {
    const shop = await this.findShopById(shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    try {
      return await this.billing.subscribe(shopId, planId, cycle, 'admin-assigned');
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
  openSupportSession(
    shop: AdminShopRecord,
    reason: string,
    actorId = 'admin-support'
  ): { scoped_token: string; expires_in: number } {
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
    return { scoped_token: scopedToken, expires_in: 900 };
  }

  async registerShop(input: {
    slug: string;
    name: string;
    city?: string;
    ownerPhone: string;
    ownerName?: string;
  }): Promise<{ id: string; tenant_id: string; slug: string; name: string; status: string; owner_user_id: string }> {
    const slug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
    if (!slug || slug.length < 3 || slug.length > 30 || !/^[a-z0-9-]{3,30}$/.test(slug)) {
      throw new HttpException({ code: 'INVALID_SLUG', message: 'Valid shop slug (3-30 chars) required' }, 400);
    }
    const normalizedOwnerPhone = normalizePhone(input.ownerPhone);
    if (!normalizedOwnerPhone) {
      throw new HttpException({ code: 'INVALID_PHONE', message: 'Valid owner phone required' }, 400);
    }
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
      return {
        id: tenantId,
        tenant_id: tenantId,
        slug: shop.slug,
        name: shop.name,
        status: shop.status,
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

  // ---- E14: platform settings (masked secrets) ----

  private resolveActorId(actor: string): string | null {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)) return actor;
    // Dev-admin identities ('admin-1') map to the seeded platform admin user.
    if (actor.startsWith('admin')) return '00000000-0000-4000-8000-000000000001';
    return null;
  }

  async listPlatformSettings(): Promise<{ key: string; set: boolean; preview: string }[]> {
    if (!this.dataSource) return [];
    const rows: { key: string; value: string }[] = await this.dataSource.query(
      'SELECT key, value FROM platform_settings ORDER BY key ASC'
    );
    return rows.map((r) => ({ key: r.key, set: true, preview: maskSecretValue(String(r.value)) }));
  }

  async setPlatformSetting(
    key: string,
    value: string,
    actor: string
  ): Promise<{ key: string; set: boolean; preview: string }> {
    if (!this.dataSource) {
      return { key, set: true, preview: maskSecretValue(value) };
    }
    await this.dataSource.query(
      `INSERT INTO platform_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [key, value, this.resolveActorId(actor)]
    );
    return { key, set: true, preview: maskSecretValue(value) };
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
      reporterName: string | null;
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
      reporterName: string | null;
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
              u.name AS "reporterName",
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
    actor: string
  ): Promise<{
    id: string;
    tenantId: string | null;
    status: string;
    resolution: string | null;
    resolvedAt: string | null;
    reporterUserId: string | null;
    targetId: string;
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
              resolved_by = $4
        WHERE id = $1::uuid AND status = 'open'
        RETURNING id::text AS id, tenant_id::text AS "tenantId", status::text AS status,
                  resolution, resolved_at AS "resolvedAt",
                  reporter_user_id::text AS "reporterUserId", target_id AS "targetId"`,
      [reportId, nextStatus, cleanResolution, this.resolveActorId(actor)]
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
    return {
      id: row.id,
      tenantId: row.tenantId ?? null,
      status: row.status,
      resolution: row.resolution ?? null,
      resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
      reporterUserId: row.reporterUserId ?? null,
      targetId: row.targetId
    };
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
