import { HttpException, Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';

interface OtpRecord {
  code: string;
  purpose: string;
  expiresAt: number;
  attempts: number;
}

// Adapter seam for the real SMS provider (FR-NTF-001). The console provider is
// for development only.
@Injectable()
export class ConsoleSmsProvider {
  async send(phone: string, message: string): Promise<void> {
    console.log('[DEV SMS] to ' + phone + ': ' + message);
  }
}

@Injectable()
export class OtpService {
  private readonly store = new Map<string, OtpRecord>();
  private readonly requestTimes = new Map<string, number[]>();

  constructor(private readonly sms: ConsoleSmsProvider) {}

  request(phone: string, purpose: string): { expiresIn: number; devCode?: string } {
    this.enforceRateLimit(phone);
    const code = String(randomInt(100000, 999999));
    this.store.set(phone + ':' + purpose, {
      code,
      purpose,
      expiresAt: Date.now() + 5 * 60 * 1000,
      attempts: 0
    });
    void this.sms.send(phone, 'Your ClothMarket verification code is ' + code);
    const result: { expiresIn: number; devCode?: string } = { expiresIn: 300 };
    // Development convenience so the flow is testable without an SMS provider.
    if (process.env.NODE_ENV !== 'production') {
      result.devCode = code;
    }
    return result;
  }

  verify(phone: string, purpose: string, code: string): boolean {
    const key = phone + ':' + purpose;
    const record = this.store.get(key);
    if (!record) return false;
    if (Date.now() > record.expiresAt) {
      this.store.delete(key);
      return false;
    }
    if (record.attempts >= 3) {
      this.store.delete(key);
      return false;
    }
    record.attempts += 1;
    if (record.code !== code) return false;
    this.store.delete(key);
    return true;
  }

  private enforceRateLimit(phone: string): void {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const times = (this.requestTimes.get(phone) ?? []).filter((t) => now - t < windowMs);
    if (times.length >= 5) {
      throw new HttpException('Too many OTP requests; try again later', 429);
    }
    times.push(now);
    this.requestTimes.set(phone, times);
  }
}
