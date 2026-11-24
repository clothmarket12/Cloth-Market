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
    const [balance, history] = await Promise.all([
      this.loyalty.balance(ctx.tenantId, normalized),
      this.loyalty.history(ctx.tenantId, normalized)
    ]);
    return { phone: normalized, balance, history };
  }
}
