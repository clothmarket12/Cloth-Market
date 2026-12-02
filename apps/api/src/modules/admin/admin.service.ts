// ARCH-008 (6.1): AdminService is now a facade. The use-case implementations
// live in admin-{shop,plan,audit,case}.service.ts; this file keeps the shared
// types, the shops-list/KPI/user/support-session concerns and delegates the
// rest. Public signatures are unchanged — the controller, schedulers and
// tests call through this facade exactly as before.

import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { BillingRepository, type SubscriptionRecord } from '../billing/billing.repository';
import { AuthService } from '../auth/auth.service';
import { type AuditListFilters } from '../../common/audit/audit.service';
import type { OnboardingSummary } from './onboarding.util';
import { AdminShopService } from './admin-shop.service';
import { AdminPlanService } from './admin-plan.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminCaseService } from './admin-case.service';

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
  /**
   * SYS-ADM-002: evidence for the "Verify payment" action — the reference the
   * shop submitted with a pending_payment request and when it was created.
   * Previously the admin could only activate blind.
   */
  subscriptionPaymentRef: string | null;
  subscriptionRequestedAt: string | null;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly billing: BillingRepository,
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    private readonly shops: AdminShopService,
    private readonly plans: AdminPlanService,
    private readonly auditSvc: AdminAuditService,
    private readonly cases: AdminCaseService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  // ---- shop half (admin-shop.service.ts) ----

  findShopById(...args: Parameters<AdminShopService['findShopById']>): Promise<AdminShopRecord | undefined> {
    return this.shops.findShopById(...args);
  }

  setStatus(...args: Parameters<AdminShopService['setStatus']>): Promise<AdminShopRecord> {
    return this.shops.setStatus(...args);
  }

  registerShop(...args: Parameters<AdminShopService['registerShop']>): ReturnType<AdminShopService['registerShop']> {
    return this.shops.registerShop(...args);
  }

  getShopSettings(...args: Parameters<AdminShopService['getShopSettings']>): ReturnType<AdminShopService['getShopSettings']> {
    return this.shops.getShopSettings(...args);
  }

  updateShopSettings(...args: Parameters<AdminShopService['updateShopSettings']>): ReturnType<AdminShopService['updateShopSettings']> {
    return this.shops.updateShopSettings(...args);
  }

  getOnboarding(...args: Parameters<AdminShopService['getOnboarding']>): Promise<OnboardingSummary> {
    return this.shops.getOnboarding(...args);
  }

  getPlatformSettingValue(...args: Parameters<AdminShopService['getPlatformSettingValue']>): Promise<string> {
    return this.shops.getPlatformSettingValue(...args);
  }

  listPlatformSettings(...args: Parameters<AdminShopService['listPlatformSettings']>): Promise<PlatformSettingRow[]> {
    return this.shops.listPlatformSettings(...args);
  }

  setPlatformSetting(...args: Parameters<AdminShopService['setPlatformSetting']>): ReturnType<AdminShopService['setPlatformSetting']> {
    return this.shops.setPlatformSetting(...args);
  }

  // ---- plan half (admin-plan.service.ts) ----

  listAllPlans(...args: Parameters<AdminPlanService['listAllPlans']>): ReturnType<AdminPlanService['listAllPlans']> {
    return this.plans.listAllPlans(...args);
  }

  createPlan(...args: Parameters<AdminPlanService['createPlan']>): ReturnType<AdminPlanService['createPlan']> {
    return this.plans.createPlan(...args);
  }

  updatePlan(...args: Parameters<AdminPlanService['updatePlan']>): ReturnType<AdminPlanService['updatePlan']> {
    return this.plans.updatePlan(...args);
  }

  subscribeShop(...args: Parameters<AdminPlanService['subscribeShop']>): Promise<SubscriptionRecord> {
    return this.plans.subscribeShop(...args);
  }

  cancelShopSubscription(...args: Parameters<AdminPlanService['cancelShopSubscription']>): Promise<SubscriptionRecord> {
    return this.plans.cancelShopSubscription(...args);
  }

  verifyShopSubscription(...args: Parameters<AdminPlanService['verifyShopSubscription']>): ReturnType<AdminPlanService['verifyShopSubscription']> {
    return this.plans.verifyShopSubscription(...args);
  }

  runDunning(...args: Parameters<AdminPlanService['runDunning']>): ReturnType<AdminPlanService['runDunning']> {
    return this.plans.runDunning(...args);
  }

  // ---- audit half (admin-audit.service.ts) ----

  retryOutbox(...args: Parameters<AdminAuditService['retryOutbox']>): ReturnType<AdminAuditService['retryOutbox']> {
    return this.auditSvc.retryOutbox(...args);
  }

  outboxStats(...args: Parameters<AdminAuditService['outboxStats']>): ReturnType<AdminAuditService['outboxStats']> {
    return this.auditSvc.outboxStats(...args);
  }

  outboxRecent(...args: Parameters<AdminAuditService['outboxRecent']>): ReturnType<AdminAuditService['outboxRecent']> {
    return this.auditSvc.outboxRecent(...args);
  }

  outboxStuck(...args: Parameters<AdminAuditService['outboxStuck']>): ReturnType<AdminAuditService['outboxStuck']> {
    return this.auditSvc.outboxStuck(...args);
  }

  runRetentionPass(...args: Parameters<AdminAuditService['runRetentionPass']>): ReturnType<AdminAuditService['runRetentionPass']> {
    return this.auditSvc.runRetentionPass(...args);
  }

  auditCsvStream(...args: Parameters<AdminAuditService['auditCsvStream']>): Promise<{ total: number; lines: AsyncIterable<string> }> {
    return this.auditSvc.auditCsvStream(...args);
  }

  buildAuditCsv(...args: Parameters<AdminAuditService['buildAuditCsv']>): string {
    return this.auditSvc.buildAuditCsv(...args);
  }

  // ---- case half (admin-case.service.ts) ----

  listReports(...args: Parameters<AdminCaseService['listReports']>): ReturnType<AdminCaseService['listReports']> {
    return this.cases.listReports(...args);
  }

  resolveReport(...args: Parameters<AdminCaseService['resolveReport']>): ReturnType<AdminCaseService['resolveReport']> {
    return this.cases.resolveReport(...args);
  }

  getReportDetail(...args: Parameters<AdminCaseService['getReportDetail']>): ReturnType<AdminCaseService['getReportDetail']> {
    return this.cases.getReportDetail(...args);
  }

  remedyReport(...args: Parameters<AdminCaseService['remedyReport']>): ReturnType<AdminCaseService['remedyReport']> {
    return this.cases.remedyReport(...args);
  }

  moderateReport(...args: Parameters<AdminCaseService['moderateReport']>): ReturnType<AdminCaseService['moderateReport']> {
    return this.cases.moderateReport(...args);
  }

  bulkReports(...args: Parameters<AdminCaseService['bulkReports']>): ReturnType<AdminCaseService['bulkReports']> {
    return this.cases.bulkReports(...args);
  }

  getOwnerContact(...args: Parameters<AdminCaseService['getOwnerContact']>): ReturnType<AdminCaseService['getOwnerContact']> {
    return this.cases.getOwnerContact(...args);
  }

  getUserContact(...args: Parameters<AdminCaseService['getUserContact']>): ReturnType<AdminCaseService['getUserContact']> {
    return this.cases.getUserContact(...args);
  }

  // ---- shops list + KPIs (kept here — the list is the facade's own concern) ----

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
    const filtered = this.shops.fallbackShops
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
    const shop = await this.shops.findShopById(shopId);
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
      subscriptionStatus: sub?.status ?? null,
      subscriptionPaymentRef: sub?.paymentRef ?? null,
      subscriptionRequestedAt: sub?.createdAt ?? null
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
    const shops = this.shops.fallbackShops;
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

  // BR-03: an audited, short-lived JWT scoped to one tenant. The tenant
  // middleware accepts it like a shop token, so support access now works
  // end-to-end (previous implementation returned an unusable token).
  //
  // adm-06: the minted token is never returned to the console — a one-time
  // support CODE is returned instead and exchanged (once) for the token by
  // the dashboard. This keeps the scoped JWT out of the admin DOM and every
  // dashboard tab click a fresh audited session.
  //
  // SYS3-API-002: the code store is now Postgres-backed (support_codes,
  // migration 082) so a code minted on instance A can be exchanged on instance
  // B under a multi-instance deployment. Exchange consumes atomically via
  // DELETE ... RETURNING so a code can never be redeemed twice. The in-memory
  // Map remains only as the no-DB / migration-in-progress fallback.
  private supportCodes = new Map<string, { token: string; expiresAt: number }>();

  /** Store keys are sha256 digests so lookups compare full-length hashes
   *  (timing-safe by construction — no short-circuit string compare). */
  private supportCodeKey(code: string): string {
    return createHash('sha256').update(code).digest('hex');
  }

  async openSupportSession(
    shop: AdminShopRecord,
    reason: string,
    actorId = 'admin-support',
    codeTtlMs = 120_000
  ): Promise<{ code: string; expires_in: number }> {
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
    const codeHash = this.supportCodeKey(code);
    const expiresAt = Date.now() + codeTtlMs;
    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query(
          `INSERT INTO support_codes (code_hash, tenant_id, actor_id, reason, scoped_token, expires_at)
           VALUES ($1, $2::uuid, $3, $4, $5, to_timestamp($6 / 1000.0))`,
          [codeHash, shop.tenantId, actorId, reason, scopedToken, expiresAt]
        );
        return { code, expires_in: Math.floor(codeTtlMs / 1000) };
      } catch (err) {
        // Fall back to in-memory if the table isn't migrated yet.
        console.error('[admin] support code persist failed:', err instanceof Error ? err.message : String(err));
      }
    }
    this.supportCodes.set(codeHash, { token: scopedToken, expiresAt });
    return { code, expires_in: Math.floor(codeTtlMs / 1000) };
  }

  async exchangeSupportCode(code: string): Promise<{ scoped_token: string; expires_in: number }> {
    const codeHash = this.supportCodeKey(code);
    if (this.dataSource?.isInitialized) {
      try {
        // One-time consume via atomic DELETE ... RETURNING (multi-instance
        // safe) — an expired or unknown code matches zero rows and falls
        // through to the in-memory fallback, which then rejects it.
        const raw = await this.dataSource.query(
          `DELETE FROM support_codes WHERE code_hash = $1 AND expires_at > now() RETURNING scoped_token`,
          [codeHash]
        );
        const rows: { scoped_token: string }[] = Array.isArray(raw?.[0]) ? raw[0] : raw;
        if (Array.isArray(rows) && rows.length > 0 && typeof rows[0]?.scoped_token === 'string') {
          return { scoped_token: rows[0].scoped_token, expires_in: 900 };
        }
      } catch (err) {
        // Fall back to in-memory on DB error (e.g. table not migrated).
        console.error('[admin] support code exchange failed:', err instanceof Error ? err.message : String(err));
      }
    }
    // Sweep expired entries lazily on every exchange.
    const now = Date.now();
    for (const [k, v] of this.supportCodes) {
      if (v.expiresAt <= now) this.supportCodes.delete(k);
    }
    const entry = this.supportCodes.get(codeHash);
    if (!entry) {
      throw new HttpException(
        { code: 'SUPPORT_CODE_INVALID', message: 'Invalid or expired support code' },
        400
      );
    }
    this.supportCodes.delete(codeHash); // one-time
    return { scoped_token: entry.token, expires_in: 900 };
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
}
