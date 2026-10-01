import { Controller, Get, HttpException, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { LoyaltyRepository } from './loyalty.repository';

@Controller('loyalty')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyRepository) {}

  @Get()
  async balance(@Query('phone') phone?: string) {
    const ctx = requireTenant();
    if (!phone) throw new HttpException('phone query param is required', 400);
    const [balance, history] = await Promise.all([
      this.loyalty.balance(ctx.tenantId, phone),
      this.loyalty.history(ctx.tenantId, phone)
    ]);
    return { phone, balance, history };
  }
}
