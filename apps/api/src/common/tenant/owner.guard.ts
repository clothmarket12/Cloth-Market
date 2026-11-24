import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { getTenantContext } from './tenant-context';

// FR-AUTH-004: tenant-scoped endpoints that require the owner (or platform
// admin) reject staff and customer identities. Apply with @UseGuards.
@Injectable()
export class OwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const ctx = getTenantContext();
    if (ctx && (ctx.role === 'owner' || ctx.role === 'admin')) {
      const req = context.switchToHttp().getRequest<any>();
      // F-85: Admin support sessions cannot mutate owner-only security/billing resources
      if (ctx.scoped && req?.method && req.method !== 'GET') {
        throw new HttpException(
          { code: 'SUPPORT_SESSION_READ_ONLY', message: 'Support sessions cannot perform owner mutations' },
          403
        );
      }
      return true;
    }
    throw new HttpException(
      { code: 'OWNER_REQUIRED', message: 'Owner role required for this operation' },
      403
    );
  }
}
