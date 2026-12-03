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
  ) {
    // SYS5-SEC-001: loud startup warning while the dev-auth impersonation
    // path is armed. The message never contains the DEV_ADMIN_TOKEN value
    // (or any other credential).
    if (
      process.env.NODE_ENV === 'development' &&
      process.env.DEV_AUTH_ENABLED === 'true' &&
      process.env.DEV_AUTH_HARD_OFF !== 'true'
    ) {
      console.warn(
        '[dev-auth] *** DEV_AUTH_ENABLED=true is ACTIVE in this process *** — ' +
          'unauthenticated X-Dev-Tenant-Id / X-Dev-User-Id / X-Dev-Role headers are accepted, ' +
          'and X-Dev-Admin-Token (matched against DEV_ADMIN_TOKEN) can impersonate a platform admin. ' +
          'This MUST never run in production (set DEV_AUTH_ENABLED=false). ' +
          'Emergency kill-switch: DEV_AUTH_HARD_OFF=true makes this path completely inert.'
      );
    }
  }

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
      // DEV-011 (6.23): metrics expose in-process counters only (no tenant
      // data), so Prometheus scrapes without a bearer token; the endpoint
      // itself stays gated by METRICS_ENABLED (404 when off).
      path.startsWith('/api/v1/metrics') ||
      path.startsWith('/api/v1/s/') ||
      path.startsWith('/api/v1/track/') ||
      path.startsWith('/api/v1/storefront/') ||
      (path === '/api/v1/returns' && req.method === 'POST') ||
      path.startsWith('/api/v1/returns/by-token/') ||
      (path === '/api/v1/shops/register' && req.method === 'POST') ||
      (path === '/api/v1/plans' && req.method === 'GET') ||
      path.startsWith('/api/v1/marketplace')
    ) {
      next();
      return;
    }

    let ctx: TenantContext | undefined;
    // SYS4-SEC-003: the platform-admin lane must be selected ONLY by the
    // DB-backed is_platform_admin claim, never by the legacy role='admin'
    // string. The tenant role_name enum no longer permits 'admin', so a
    // role='admin' string in a tenant JWT is at best stale and must stay a
    // TENANT request (enforceTenantStatus re-syncs the live role). This flag
    // is the single source of truth for the bottom dispatch below.
    let isPlatformAdmin = false;
    const auth: string | undefined = req.headers?.authorization;
    if (auth && auth.startsWith('Bearer ')) {
      let payload: Record<string, unknown>;
      try {
        payload = this.jwt.verify(auth.slice(7)) as Record<string, unknown>;
      } catch {
        throw new UnauthorizedException('Invalid or expired token');
      }
      // ADM-01: TOTP-enrollment tokens are only valid on /auth/2fa endpoints.
      if (payload.typ === 'totp_enroll' || payload.scope === 'totp_enroll') {
        throw new ForbiddenException('TOTP enrollment tokens are only valid on /auth/2fa endpoints');
      }
      // SYS-ADM-006 / SYS4-SEC-003: the platform-admin lane is keyed ONLY on
      // the DB-backed is_platform_admin claim (re-verified per request by
      // enforceAdminStatus) AND the /admin surface. A bare role='admin' claim
      // stays a TENANT request (the tenant role_name enum no longer carries
      // 'admin'); otherwise one role_assignments row with 'admin' sent every
      // request of that user into platform context and then 403
      // ADMIN_ACCESS_REVOKED (full lockout). enforceTenantStatus re-syncs the
      // live role from role_assignments.
      if (payload.is_platform_admin === true && path.startsWith('/api/v1/admin') && payload.sub) {
        ctx = {
          tenantId: '',
          userId: String(payload.sub),
          role: 'admin',
          scoped: false
        };
        isPlatformAdmin = true;
      } else if (payload.tenant_id && payload.sub) {
        ctx = {
          tenantId: String(payload.tenant_id),
          userId: String(payload.sub),
          role: (payload.role as TenantContext['role']) ?? 'customer',
          scoped: payload.scoped === true,
          reason: typeof payload.reason === 'string' ? payload.reason : undefined
        };
        if (
          (payload.customer === true || ctx.role === 'customer') &&
          !path.startsWith('/api/v1/storefront/')
        ) {
          throw new ForbiddenException('Customer tokens are only valid on storefront endpoints');
        }
        if (ctx.role === 'api' && !path.startsWith('/api/v1/pub')) {
          throw new ForbiddenException('API keys are only valid on /api/v1/pub endpoints');
        }
        if (
          ctx.scoped &&
          req.method &&
          req.method !== 'GET' &&
          req.method !== 'HEAD' &&
          req.method !== 'OPTIONS'
        ) {
          throw new ForbiddenException({
            code: 'SUPPORT_SESSION_READ_ONLY',
            message: 'Support sessions cannot perform mutations'
          });
        }
      } else if (payload.sub && (payload.customer === true || payload.role === 'customer')) {
        if (!path.startsWith('/api/v1/storefront/')) {
          throw new ForbiddenException('Customer tokens are only valid on storefront endpoints');
        }
      }
    } else if (
      process.env.NODE_ENV === 'development' &&
      process.env.DEV_AUTH_ENABLED === 'true' &&
      // SYS5-SEC-002: hard kill-switch — when DEV_AUTH_HARD_OFF=true the
      // dev-auth path is COMPLETELY inert, even in development (the request
      // falls through to the unauthenticated customer fallback below).
      process.env.DEV_AUTH_HARD_OFF !== 'true'
    ) {
      const devTenant = req.headers?.['x-dev-tenant-id'] as string | undefined;
      const devUser = req.headers?.['x-dev-user-id'] as string | undefined;
      const rawDevRole = req.headers?.['x-dev-role'] as string | undefined;
      const devRole: TenantContext['role'] =
        rawDevRole === 'staff' || rawDevRole === 'manager' || rawDevRole === 'customer' || rawDevRole === 'admin'
          ? rawDevRole
          : 'owner';
      if (devUser && devUser.startsWith('admin')) {
        // SEC-001 (cycle-2 hardening) + SYS5-SEC-002: admin impersonation
        // requires DEV_ADMIN_TOKEN to be present, NON-EMPTY (an empty string
        // counts as unset) AND exactly matching the X-Dev-Admin-Token header.
        // When any check fails the request falls back to the unprivileged
        // customer context and admin routes 403 via requireAdmin. The token
        // value is NEVER logged — only the dev identity and the
        // accept/reject reason appear in the warning below.
        const requiredToken = process.env.DEV_ADMIN_TOKEN;
        const suppliedToken = req.headers?.['x-dev-admin-token'];
        if (
          typeof requiredToken !== 'string' ||
          requiredToken.length === 0 ||
          typeof suppliedToken !== 'string' ||
          suppliedToken !== requiredToken
        ) {
          console.warn(
            '[dev-auth] admin identity rejected (' +
              (requiredToken ? 'token mismatch' : 'DEV_ADMIN_TOKEN unset or empty') +
              '): ' +
              devUser
          );
          ctx = undefined;
        } else {
          console.warn('[dev-auth] admin identity accepted: ' + devUser);
          ctx = { tenantId: '', userId: devUser, role: 'admin', scoped: false };
          isPlatformAdmin = true;
        }
      } else if (devTenant && devUser) {
        ctx = { tenantId: devTenant, userId: devUser, role: devRole, scoped: false };
      }
    }

    const fallback: TenantContext = { tenantId: '', userId: '', role: 'customer', scoped: false };
    const resolved = ctx ?? fallback;
    if (!this.dataSource) {
      // Unit tests and in-memory runs construct the middleware without a
      // DataSource; no DB check can run.
      runWithTenant(resolved, next);
      return;
    }
    if (isPlatformAdmin) {
      // adm-04: platform-admin sessions are re-validated against the users
      // table (status + is_platform_admin) on every request, so a blocked
      // or demoted admin loses access immediately instead of after JWT expiry.
      void this.enforceAdminStatus(resolved, req, res, next);
      return;
    }
    if (!resolved.tenantId) {
      runWithTenant(resolved, next);
      return;
    }
    void this.enforceTenantStatus(resolved, req, res, next);
  }

  private sendProblem(res: any, status: number, code: string, message: string, path?: string): void {
    const title = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 503 ? 'Service Unavailable' : 'Error';
    res
      .status(status)
      .setHeader('Content-Type', 'application/problem+json')
      .json({
        type: `urn:clothmarket:error:${code.toLowerCase()}`,
        title,
        status,
        detail: message,
        instance: path ?? '',
        code,
        message
      });
  }

  // Suspension & membership enforcement: suspended, pending, or deleted tenants are
  // rejected before any handler runs (BR-01/BR-13, F-51, F-013, F-024, F-064 fail-closed).
  private async enforceTenantStatus(ctx: TenantContext, req: any, res: any, next: () => void): Promise<void> {
    const path: string = (req?.originalUrl ?? req?.url ?? '').split('?')[0];
    try {
      const rows: { status: string }[] = await this.dataSource!.query(
        'SELECT status::text AS status FROM tenants WHERE id = $1 AND deleted_at IS NULL',
        [ctx.tenantId]
      );
      if (!rows || rows.length === 0 || rows[0].status !== 'approved') {
        this.sendProblem(res, 403, 'TENANT_UNAVAILABLE', 'Tenant is suspended, pending approval, or deleted', path);
        return;
      }

      // F-024: For Bearer JWT users (UUID userId, non-support, non-api, non-customer), verify active role_assignments
      // so removed or demoted staff cannot continue operating with a 12h JWT.
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.userId);
      if (isUuid && !ctx.scoped && ctx.role !== 'api' && ctx.role !== 'customer') {
        const mrows: { user_exists: boolean; is_blocked: boolean; is_admin: boolean; active_role: string | null }[] =
          await this.dataSource!.query(
            `SELECT
               EXISTS (SELECT 1 FROM users u WHERE u.id = $1::uuid) AS user_exists,
               EXISTS (SELECT 1 FROM users u WHERE u.id = $1::uuid AND COALESCE(u.status::text, 'active') = 'blocked') AS is_blocked,
               EXISTS (SELECT 1 FROM users u WHERE u.id = $1::uuid AND COALESCE(u.is_platform_admin, false) = true) AS is_admin,
               (SELECT platform_active_role($1::uuid, $2::uuid)) AS active_role`,
            [ctx.userId, ctx.tenantId]
          );
        const m = mrows[0];
        if (m?.is_blocked) {
          this.sendProblem(res, 403, 'USER_BLOCKED', 'User account is blocked', path);
          return;
        }
        // Cycle-1 hardening: a UUID subject whose user row no longer exists
        // is treated as revoked rather than skipped (12h JWT window).
        if (m && !m.user_exists) {
          this.sendProblem(res, 403, 'MEMBERSHIP_REVOKED', 'User account no longer exists', path);
          return;
        }
        if (m?.user_exists && !m.is_admin) {
          if (!m.active_role) {
            this.sendProblem(res, 403, 'MEMBERSHIP_REVOKED', 'Staff membership is no longer active for this shop', path);
            return;
          }
          // Synchronize context role with live DB role in case staff was demoted from owner/manager
          ctx.role = m.active_role as TenantContext['role'];
        }
      }
    } catch (err) {
      console.error('[tenant] status check failed:', err instanceof Error ? err.message : String(err));
      // F-013: Fail closed across ALL HTTP methods when tenant status cannot be verified.
      this.sendProblem(res, 503, 'TENANT_CHECK_UNAVAILABLE', 'Unable to verify tenant status', path);
      return;
    }
    runWithTenant(ctx, next);
  }

  private readonly adminStatusCache = new Map<string, { ok: boolean; at: number }>();
  private static readonly ADMIN_STATUS_CACHE_TTL_MS = 30_000;

  // adm-04: per-request DB re-validation of platform-admin JWTs. Non-UUID
  // subjects are dev-auth identities (X-Dev-User-Id, already gated by
  // DEV_ADMIN_TOKEN) and skip the DB check. Results are cached briefly so
  // the /admin surface pays at most one users PK lookup per admin per 30s.
  private async enforceAdminStatus(ctx: TenantContext, req: any, res: any, next: () => void): Promise<void> {
    const path: string = (req?.originalUrl ?? req?.url ?? '').split('?')[0];
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.userId);
    if (!isUuid) {
      runWithTenant(ctx, next);
      return;
    }
    const now = Date.now();
    const cached = this.adminStatusCache.get(ctx.userId);
    if (cached && now - cached.at < TenantMiddleware.ADMIN_STATUS_CACHE_TTL_MS) {
      if (!cached.ok) {
        this.sendProblem(res, 403, 'ADMIN_ACCESS_REVOKED', 'Admin access has been revoked', path);
        return;
      }
      runWithTenant(ctx, next);
      return;
    }
    try {
      const rows: { status: string; is_platform_admin: boolean }[] = await this.dataSource!.query(
        `SELECT COALESCE(status::text, 'active') AS status,
                COALESCE(is_platform_admin, false) AS is_platform_admin
           FROM users WHERE id = $1::uuid`,
        [ctx.userId]
      );
      const u = rows?.[0];
      const ok = !!u && u.status !== 'blocked' && u.is_platform_admin === true;
      this.adminStatusCache.set(ctx.userId, { ok, at: now });
      if (!ok) {
        this.sendProblem(res, 403, 'ADMIN_ACCESS_REVOKED', 'Admin access has been revoked', path);
        return;
      }
    } catch (err) {
      console.error('[tenant] admin status check failed:', err instanceof Error ? err.message : String(err));
      this.sendProblem(res, 503, 'ADMIN_CHECK_UNAVAILABLE', 'Unable to verify admin status', path);
      return;
    }
    runWithTenant(ctx, next);
  }

  // Public API authentication: X-Api-Key resolves the tenant via the
  // SECURITY DEFINER lookup (migration 010/027) before any request handling.
  private async handlePublicApi(req: any, res: any, next: () => void): Promise<void> {
    const path: string = (req?.originalUrl ?? req?.url ?? '').split('?')[0];
    const key: string | undefined = req.headers?.['x-api-key'];
    if (!key || !this.dataSource) {
      this.sendProblem(res, 401, 'API_KEY_REQUIRED', 'X-Api-Key header required', path);
      return;
    }
    const hash = createHash('sha256').update(key).digest('hex');
    try {
      const rows: { tenant_id: string; active: boolean; scopes?: string[] }[] = await this.dataSource.query(
        'SELECT * FROM api_key_lookup($1)',
        [hash]
      );
      if (!rows || rows.length === 0 || !rows[0].active) {
        this.sendProblem(res, 401, 'API_KEY_INVALID', 'Unknown or inactive API key', path);
        return;
      }
      try {
        const trows: { status: string }[] = await this.dataSource.query(
          'SELECT status::text AS status FROM tenants WHERE id = $1 AND deleted_at IS NULL',
          [rows[0].tenant_id]
        );
        if (!trows || trows.length === 0 || trows[0].status !== 'approved') {
          this.sendProblem(res, 403, 'TENANT_UNAVAILABLE', 'Tenant is not active', path);
          return;
        }
      } catch (err) {
        console.error('[pub-api] tenant status check failed:', err instanceof Error ? err.message : String(err));
        // F-013: Fail closed when tenant status check fails on Public API.
        this.sendProblem(res, 503, 'TENANT_CHECK_UNAVAILABLE', 'Unable to verify tenant status', path);
        return;
      }
      const ctx: TenantContext = {
        tenantId: rows[0].tenant_id,
        userId: 'api-key',
        role: 'api',
        scoped: false,
        scopes: Array.isArray(rows[0].scopes) ? rows[0].scopes : ['products:read', 'orders:read']
      };
      runWithTenant(ctx, next);
    } catch (err) {
      console.error('[pub-api] key lookup failed:', err instanceof Error ? err.message : String(err));
      this.sendProblem(res, 500, 'AUTH_LOOKUP_FAILED', 'Key lookup failed', path);
    }
  }
}
