import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { normalizePhone } from '@clothmarket/shared';
import { LoyaltyEntry, LoyaltyRepository } from './loyalty.repository';

@Injectable()
export class InMemoryLoyaltyRepository extends LoyaltyRepository {
  private readonly ledger: LoyaltyEntry[] = [];

  async balance(tenantId: string, rawPhone: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    return this.ledger
      .filter((e) => e.tenantId === tenantId && e.phone === phone)
      .reduce((sum, e) => sum + e.delta, 0);
  }

  async earn(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    const phone = normalizePhone(rawPhone);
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

  async redeem(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    const phone = normalizePhone(rawPhone);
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

  // loy-01: credit redeemed points back; idempotent per refId.
  async redeemReversal(tenantId: string, rawPhone: string, points: number, refId: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    if (!Number.isFinite(points) || points <= 0) return this.balance(tenantId, phone);
    if (this.ledger.some((l) => l.reason === 'redeem_reversal' && l.refId === refId)) {
      return this.balance(tenantId, phone);
    }
    const current = await this.balance(tenantId, phone);
    const balanceAfter = current + Math.floor(points);
    this.ledger.push({
      id: randomUUID(),
      tenantId,
      phone,
      delta: Math.floor(points),
      reason: 'redeem_reversal',
      refId,
      balanceAfter,
      at: new Date().toISOString()
    });
    return balanceAfter;
  }

  async clawback(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    const current = await this.balance(tenantId, phone);
    const deduct = Math.min(Math.max(0, current), Math.max(0, points));
    if (deduct <= 0) return current;
    const balanceAfter = current - deduct;
    this.ledger.push({
      id: randomUUID(),
      tenantId,
      phone,
      delta: -deduct,
      reason,
      refId,
      balanceAfter,
      at: new Date().toISOString()
    });
    return balanceAfter;
  }

  async history(tenantId: string, rawPhone: string): Promise<LoyaltyEntry[]> {
    const phone = normalizePhone(rawPhone);
    return this.ledger
      .filter((e) => e.tenantId === tenantId && e.phone === phone)
      .reverse();
  }
}
