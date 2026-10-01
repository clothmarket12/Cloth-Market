import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LoyaltyEntry, LoyaltyRepository } from './loyalty.repository';

@Injectable()
export class InMemoryLoyaltyRepository extends LoyaltyRepository {
  private readonly ledger: LoyaltyEntry[] = [];

  async balance(tenantId: string, phone: string): Promise<number> {
    return this.ledger
      .filter((e) => e.tenantId === tenantId && e.phone === phone)
      .reduce((sum, e) => sum + e.delta, 0);
  }

  async earn(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    const balanceAfter = (await this.balance(tenantId, phone)) + points;
    this.ledger.push({
      id: randomUUID(),
      tenantId,
      phone,
      delta: points,
      reason,
      refId,
      balanceAfter,
      at: new Date().toISOString()
    });
    return balanceAfter;
  }

  async redeem(tenantId: string, phone: string, points: number, reason: string, refId?: string): Promise<number> {
    const current = await this.balance(tenantId, phone);
    if (current < points) throw new Error('INSUFFICIENT_POINTS');
    const balanceAfter = current - points;
    this.ledger.push({
      id: randomUUID(),
      tenantId,
      phone,
      delta: -points,
      reason,
      refId,
      balanceAfter,
      at: new Date().toISOString()
    });
    return balanceAfter;
  }

  async history(tenantId: string, phone: string): Promise<LoyaltyEntry[]> {
    return this.ledger
      .filter((e) => e.tenantId === tenantId && e.phone === phone)
      .reverse();
  }
}
