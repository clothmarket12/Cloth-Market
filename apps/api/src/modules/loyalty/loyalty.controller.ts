import { Controller, Get, HttpException, Query } from '@nestjs/common';
import { normalizePhone } from '@clothmarket/shared';
import { requireTenant } from '../../common/tenant/tenant-context';
import { LoyaltyRepository } from './loyalty.repository';

@Controller('loyalty')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyRepository) {}

  @Get()
  async balance(@Query('phone') phone?: string) {
    const ctx = requireTenant();
    if (!phone) throw new HttpException('phone query param is required', 400);
    const normalized = normalizePhone(phone);
    // loy-02: expose the tenant's loyalty economics so UIs can show rates,
    // disable the redeem control, and display the expiry policy.
    const [balance, history, config] = await Promise.all([
      this.loyalty.balance(ctx.tenantId, normalized),
      this.loyalty.history(ctx.tenantId, normalized),
      this.loyalty.getConfig(ctx.tenantId)
    ]);
    return { phone: normalized, balance, history, config };
  }
}
