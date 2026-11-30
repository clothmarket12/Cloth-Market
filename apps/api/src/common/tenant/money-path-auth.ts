import { HttpException } from '@nestjs/common';
import { PinService } from '../../modules/auth/pin.service';
import type { TenantContext } from './tenant-context';

/**
 * SYS-API-010: one authorization gate for money-path mutations (returns
 * approve/reject, paid-order cancellation, …). Owner/manager/admin pass;
 * everyone else needs a single-use PIN-elevation token bound to the tenant.
 * Extracted from ReturnsController so cancel-with-refund and returns/voids
 * enforce the SAME BR-12 control instead of drifting apart.
 */
export async function assertMoneyPathAuthorized(
  pin: PinService | undefined,
  ctx: Pick<TenantContext, 'role' | 'tenantId'>,
  elevationToken: string | undefined,
  options: { field: string; action: string }
): Promise<void> {
  if (ctx.role === 'owner' || ctx.role === 'manager' || ctx.role === 'admin') {
    return;
  }
  if (pin && (await pin.checkElevationAsync(elevationToken, 'pos_sensitive', ctx.tenantId, true))) {
    return;
  }
  throw new HttpException(
    {
      code: 'PIN_REQUIRED',
      message: 'Manager PIN or owner/manager role required to ' + options.action,
      field: options.field
    },
    403
  );
}
