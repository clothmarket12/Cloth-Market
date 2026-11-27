import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { normalizePhone } from '@clothmarket/shared';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyConfig, LoyaltyEntry, LoyaltyRepository } from './loyalty.repository';

@Injectable()
export class InMemoryLoyaltyRepository extends LoyaltyRepository {
  private readonly ledger: LoyaltyEntry[] = [];
  private readonly configs = new Map<string, LoyaltyConfig>();

  // loy-02: @Optional() so Nest DI (no-DB mode) passes undefined and the JS
  // default Date.now applies; unit tests inject a fake clock to time-travel.
  constructor(@Optional() private readonly clock: () => number = Date.now) {
    super();
  }

  async getConfig(tenantId: string): Promise<LoyaltyConfig> {
    return this.configs.get(tenantId) ?? { ...DEFAULT_LOYALTY_CONFIG };
  }

  // loy-02: test/fallback seam; the no-DB admin path cannot persist config.
  setConfig(tenantId: string, cfg: LoyaltyConfig): void {
    this.configs.set(tenantId, cfg);
  }

  private entriesFor(tenantId: string, phone: string): LoyaltyEntry[] {
    return this.ledger.filter((e) => e.tenantId === tenantId && e.phone === phone);
  }

  private isExpired(e: LoyaltyEntry): boolean {
    return (e.remaining ?? 0) > 0 && !!e.expiresAt && Date.parse(e.expiresAt) <= this.clock();
  }

  async balance(tenantId: string, rawPhone: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    return this.entriesFor(tenantId, phone)
      .reduce((sum, e) => sum + e.delta - (this.isExpired(e) ? (e.remaining ?? 0) : 0), 0);
  }

  // loy-02: consume expiring earn batches FIFO (soonest-expiring first).
  private consumeFifo(entries: LoyaltyEntry[], points: number): void {
    let left = points;
    const live = entries
      .filter((e) => (e.remaining ?? 0) > 0 && !this.isExpired(e))
      .sort((a, b) => (a.expiresAt ?? '9999').localeCompare(b.expiresAt ?? '9999') || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    for (const e of live) {
      if (left <= 0) break;
      const take = Math.min(e.remaining ?? 0, left);
      e.remaining = (e.remaining ?? 0) - take;
      left -= take;
    }
  }

  async earn(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    const cfg = await this.getConfig(tenantId);
    if (!cfg.enabled) return this.balance(tenantId, rawPhone);
    const phone = normalizePhone(rawPhone);
    const balanceAfter = (await this.balance(tenantId, phone)) + points;
    this.ledger.push({
      id: randomUUID(), tenantId, phone, delta: points, reason, refId, balanceAfter,
      at: new Date(this.clock()).toISOString(),
      remaining: points,
      expiresAt: cfg.expiryDays != null && cfg.expiryDays > 0
        ? new Date(this.clock() + cfg.expiryDays * 86_400_000).toISOString()
        : undefined
    });
    return balanceAfter;
  }

  async redeem(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    if (!Number.isFinite(points) || points <= 0) throw new Error('INVALID_POINTS');
    const cfg = await this.getConfig(tenantId);
    if (!cfg.enabled) throw new Error('LOYALTY_DISABLED');
    const phone = normalizePhone(rawPhone);
    const entries = this.entriesFor(tenantId, phone);
    const current = await this.balance(tenantId, phone);
    if (current < points) throw new Error('INSUFFICIENT_POINTS');
    this.consumeFifo(entries, points);
    const balanceAfter = current - points;
    this.ledger.push({ id: randomUUID(), tenantId, phone, delta: -points, reason, refId, balanceAfter, at: new Date(this.clock()).toISOString() });
    return balanceAfter;
  }

  // loy-01: credit redeemed points back; idempotent per refId.
  // loy-02: reversal credits never expire and are consumed FIFO-last.
  async redeemReversal(tenantId: string, rawPhone: string, points: number, refId: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    if (!Number.isFinite(points) || points <= 0) return this.balance(tenantId, phone);
    if (this.ledger.some((l) => l.reason === 'redeem_reversal' && l.refId === refId)) {
      return this.balance(tenantId, phone);
    }
    const current = await this.balance(tenantId, phone);
    const balanceAfter = current + Math.floor(points);
    this.ledger.push({ id: randomUUID(), tenantId, phone, delta: Math.floor(points), reason: 'redeem_reversal', refId, balanceAfter, at: new Date(this.clock()).toISOString() });
    return balanceAfter;
  }

  async clawback(tenantId: string, rawPhone: string, points: number, reason: string, refId?: string): Promise<number> {
    const phone = normalizePhone(rawPhone);
    const entries = this.entriesFor(tenantId, phone);
    const current = await this.balance(tenantId, phone);
    const deduct = Math.min(Math.max(0, current), Math.max(0, points));
    if (deduct <= 0) return current;
    this.consumeFifo(entries, deduct);
    const balanceAfter = current - deduct;
    this.ledger.push({ id: randomUUID(), tenantId, phone, delta: -deduct, reason, refId, balanceAfter, at: new Date(this.clock()).toISOString() });
    return balanceAfter;
  }

  async history(tenantId: string, rawPhone: string): Promise<LoyaltyEntry[]> {
    const phone = normalizePhone(rawPhone);
    return this.entriesFor(tenantId, phone).reverse();
  }
}
