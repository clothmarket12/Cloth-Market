import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { BillingRepository } from '../billing/billing.repository';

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
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private async loadShops(): Promise<AdminShopRecord[]> {
    if (!this.dataSource) return this.fallbackShops;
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
       WHERE deleted_at IS NULL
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

  async listShops(): Promise<(AdminShopRecord & { planName: string })[]> {
    const shops = await this.loadShops();
    const subs = await this.billing.listSubscriptions();
    return shops.map((s) => ({
      ...s,
      planName: subs.find((sub) => sub.tenantId === s.tenantId)?.planName ?? 'None'
    }));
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
  ): Promise<unknown> {
    const shop = (await this.listShops()).find((s) => s.id === shopId);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    try {
      return await this.billing.subscribe(shopId, planId, cycle);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'PLAN_NOT_FOUND') throw new HttpException('PLAN_NOT_FOUND', 404);
      throw err;
    }
  }

  // BR-03: an audited, short-lived JWT scoped to one tenant. The tenant
  // middleware accepts it like a shop token, so support access now works
  // end-to-end (previous implementation returned an unusable token).
  openSupportSession(
    shop: AdminShopRecord,
    reason: string
  ): { scoped_token: string; expires_in: number } {
    const scopedToken = this.jwt.sign(
      {
        sub: 'admin-support',
        tenant_id: shop.tenantId,
        role: 'owner',
        scoped: true,
        reason
      },
      { expiresIn: '15m' }
    );
    return { scoped_token: scopedToken, expires_in: 900 };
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
}
