import { HttpException } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

// Tenant isolation layer 2 of 4 (see docs/Architecture.md section 5):
// JWT claim -> this middleware context -> repository scoping -> DB row-level security.
export interface TenantContext {
  tenantId: string;
  userId: string;
  role: 'owner' | 'manager' | 'staff' | 'admin' | 'customer' | 'api';
  scoped: boolean; // true when an admin holds a short-lived support-session token (BR-03)
  reason?: string;
  scopes?: string[];
}

const storage = new AsyncLocalStorage<TenantContext>();

export function runWithTenant(ctx: TenantContext, fn: () => unknown): unknown {
  return storage.run(ctx, fn);
}

export function getTenantContext(): TenantContext | undefined {
  return storage.getStore();
}

export function requireTenant(): TenantContext {
  const ctx = storage.getStore();
  if (!ctx || !ctx.tenantId) {
    throw new HttpException(
      { code: 'TENANT_SCOPE_VIOLATION', message: 'No tenant context for this request' },
      403
    );
  }
  return ctx;
}
