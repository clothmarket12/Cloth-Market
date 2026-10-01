import { ForbiddenException, Inject, Injectable, NestMiddleware, Optional, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { runWithTenant, TenantContext } from './tenant-context';

// Tenant isolation layer 2 of 4 (Architecture.md section 5): resolves the
// tenant context per request. Shop tokens carry a tenant_id claim; public API
// routes authenticate with a per-shop API key (FR-API-001); in non-production
// builds an X-Dev-Tenant-Id header is accepted for local development.
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(
    private readonly jwt: JwtService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  use(req: any, res: any, next: () => void): void {
    // Nest's Express adapter leaves req.path as '/'; the real path is in
    // originalUrl (or url). Strip the query string for matching.
    const path: string = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (path.startsWith('/api/v1/pub')) {
      void this.handlePublicApi(req, res, next);
      return;
    }

    if (
      path.startsWith('/api/v1/auth') ||
      path.startsWith('/api/v1/health') ||
      path.startsWith('/api/v1/s/') ||
      path.startsWith('/api/v1/track/') ||
      // FR-STF-006: customer accounts are OTP-authenticated per request;
      // the customer token carries the tenant scope itself.
      path.startsWith('/api/v1/storefront/') ||
      // FR-ORD-008: return CREATION is public (from the tracking page);
      // list/approve/reject stay tenant-scoped.
      (path === '/api/v1/returns' && req.method === 'POST') ||
      path.startsWith('/api/v1/marketplace')
    ) {
      next();
      return;
    }

    let ctx: TenantContext | undefined;
    const auth: string | undefined = req.headers?.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      let payload: Record<string, unknown>;
      try {
        payload = this.jwt.verify(auth.slice(7)) as Record<string, unknown>;
      } catch {
        throw new UnauthorizedException('Invalid or expired token');
      }
      if (payload.tenant_id && payload.sub) {
        ctx = {
          tenantId: String(payload.tenant_id),
          userId: String(payload.sub),
          role: (payload.role as TenantContext['role']) ?? 'customer',
          scoped: payload.scoped === true,
          reason: typeof payload.reason === 'string' ? payload.reason : undefined
        };
        // SEC-01: role surfaces. Customer tokens (storefront OTP login)
        // must only reach /storefront/*; API keys only /pub/v1. Without
        // this, requireTenant() (role-blind) let customer JWTs drive
        // internal tenant endpoints (C-1).
        if (payload.customer === true && !path.startsWith('/api/v1/storefront/')) {
          throw new ForbiddenException('Customer tokens are only valid on storefront endpoints');
        }
        if (ctx.role === 'api' && !path.startsWith('/api/v1/pub')) {
          throw new ForbiddenException('API keys are only valid on /api/v1/pub endpoints');
        }
      }
    } else if (process.env.DEV_AUTH_ENABLED === 'true' && process.env.NODE_ENV !== 'production') {
      const devTenant = req.headers?.['x-dev-tenant-id'] as string | undefined;
      const devUser = req.headers?.['x-dev-user-id'] as string | undefined;
      // Dev-only role override so RBAC paths are testable without JWT setup.
      const devRole = (req.headers?.['x-dev-role'] as string | undefined) === 'staff' ? 'staff' : 'owner';
      if (devUser && devUser.startsWith('admin')) {
        // Dev admin identity: no tenant context; admin routes verify the role.
        ctx = { tenantId: '', userId: devUser, role: 'admin', scoped: false };
      } else if (devTenant && devUser) {
        ctx = { tenantId: devTenant, userId: devUser, role: devRole, scoped: false };
      }
    }

    const fallback: TenantContext = { tenantId: '', userId: '', role: 'customer', scoped: false };
    const resolved = ctx ?? fallback;
    if (!resolved.tenantId || resolved.role === 'admin' || !this.dataSource) {
      runWithTenant(resolved, next);
      return;
    }
    void this.enforceTenantStatus(resolved, res, next);
  }

  // Suspension enforcement: suspended, pending, or deleted tenants are
  // rejected before any handler runs (BR-01/BR-13).
  private async enforceTenantStatus(ctx: TenantContext, res: any, next: () => void): Promise<void> {
    try {
      const rows: { status: string }[] = await this.dataSource!.query(
        'SELECT status::text AS status FROM tenants WHERE id = $1 AND deleted_at IS NULL',
        [ctx.tenantId]
      );
      if (!rows || rows.length === 0 || rows[0].status !== 'approved') {
        res
          .status(403)
          .json({ code: 'TENANT_UNAVAILABLE', message: 'Tenant is suspended, pending approval, or deleted' });
        return;
      }
    } catch (err) {
      // Fail open only on infrastructure errors so a DB hiccup cannot
      // brick the API; tenant state mismatches still fail closed above.
      console.error('[tenant] status check failed:', err instanceof Error ? err.message : String(err));
    }
    runWithTenant(ctx, next);
  }

  // Public API authentication: X-Api-Key resolves the tenant via the
  // SECURITY DEFINER lookup (migration 010) before any request handling.
  private async handlePublicApi(req: any, res: any, next: () => void): Promise<void> {
    const key: string | undefined = req.headers?.['x-api-key'];
    if (!key || !this.dataSource) {
      res.status(401).json({ code: 'API_KEY_REQUIRED', message: 'X-Api-Key header required' });
      return;
    }
    const hash = createHash('sha256').update(key).digest('hex');
    try {
      const rows: { tenant_id: string; active: boolean }[] = await this.dataSource.query(
        'SELECT * FROM api_key_lookup($1)',
        [hash]
      );
      if (!rows || rows.length === 0 || !rows[0].active) {
        res.status(401).json({ code: 'API_KEY_INVALID', message: 'Unknown or inactive API key' });
        return;
      }
      try {
        const trows: { status: string }[] = await this.dataSource.query(
          'SELECT status::text AS status FROM tenants WHERE id = $1 AND deleted_at IS NULL',
          [rows[0].tenant_id]
        );
        if (!trows || trows.length === 0 || trows[0].status !== 'approved') {
          res.status(403).json({ code: 'TENANT_UNAVAILABLE', message: 'Tenant is not active' });
          return;
        }
      } catch (err) {
        console.error('[pub-api] tenant status check failed:', err instanceof Error ? err.message : String(err));
      }
      const ctx: TenantContext = {
        tenantId: rows[0].tenant_id,
        userId: 'api-key',
        role: 'api',
        scoped: false
      };
      runWithTenant(ctx, next);
    } catch (err) {
      console.error('[pub-api] key lookup failed:', err instanceof Error ? err.message : String(err));
      res.status(500).json({ code: 'AUTH_LOOKUP_FAILED', message: 'Key lookup failed' });
    }
  }
}
