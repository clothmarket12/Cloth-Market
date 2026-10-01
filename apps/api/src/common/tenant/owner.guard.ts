import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { getTenantContext } from './tenant-context';

// FR-AUTH-004: tenant-scoped endpoints that require the owner (or platform
// admin) reject staff and customer identities. Apply with @UseGuards.
@Injectable()
export class OwnerGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    const ctx = getTenantContext();
    if (ctx && (ctx.role === 'owner' || ctx.role === 'admin')) return true;
    throw new HttpException(
      { code: 'OWNER_REQUIRED', message: 'Owner role required for this operation' },
      403
    );
  }
}
