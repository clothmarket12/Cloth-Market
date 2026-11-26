import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withTx } from '../../database/tx-context';

interface OtpRecord {
  codeHash: string;
  purpose: string;
  expiresAt: number;
  attempts: number;
}

function hashOtpCode(code: string): string {
  return createHash('sha256').update('cm_otp_v1:' + code).digest('hex');
}

// Adapter seam for the real SMS provider (FR-NTF-001). The console provider is
// for development only.
@Injectable()
export class ConsoleSmsProvider {
  async send(phone: string, message: string): Promise<void> {
    if (process.env.NODE_ENV === 'development') {
      console.log('[DEV SMS] to ' + phone + ': ' + message);
    }
  }
}

@Injectable()
export class OtpService {
  private readonly store = new Map<string, OtpRecord>();
  private readonly requestTimes = new Map<string, number[]>();

  constructor(
    private readonly sms: ConsoleSmsProvider,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async request(rawPhone: string, purpose: string): Promise<{ expiresIn: number; devCode?: string }> {
    const phone = normalizePhone(rawPhone);
    await this.enforceRateLimit(phone);
    // F-084: randomInt upper bound is exclusive, so use 1000000 to include 999999.
    const code = String(randomInt(100000, 1000000));
    const codeHash = hashOtpCode(code);
    const expiresAtMs = Date.now() + 5 * 60 * 1000;

    this.store.set(phone + ':' + purpose, {
      codeHash,
      purpose,
      expiresAt: expiresAtMs,
      attempts: 0
    });

    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query(
          `INSERT INTO otp_challenges (phone, purpose, code_hash, expires_at, attempts, created_at)
           VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), 0, now())
           ON CONFLICT (phone, purpose) DO UPDATE
             SET code_hash = EXCLUDED.code_hash,
                 expires_at = EXCLUDED.expires_at,
                 attempts = 0,
                 created_at = now()`,
          [phone, purpose, codeHash, expiresAtMs]
        );
      } catch {
        // Fallback to in-memory map if table not ready
      }
    }

    try {
      await this.sms.send(phone, 'Your ClothMarket verification code is ' + code);
    } catch {
      // non-fatal
    }
    const result: { expiresIn: number; devCode?: string } = { expiresIn: 300 };
    // F-01: devCode is strictly restricted to development mode with DEV_AUTH_ENABLED=true.
    if (process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true') {
      result.devCode = code;
    }
    return result;
  }

  /**
   * Validates the OTP code without consuming it yet (used so 2FA TOTP checks
   * can run before the OTP is deleted — F-19).
   * P5-B04 / PR4-01: Atomic attempt incrementing under PostgreSQL row lock.
   */
  async peekVerify(rawPhone: string, purpose: string, code: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    const key = phone + ':' + purpose;
    const expectedHash = hashOtpCode(code);

    if (this.dataSource?.isInitialized) {
      try {
        // Atomic verification and attempt incrementing under PostgreSQL row lock (P5-B04)
        // If expired or attempts >= 3, updates 0 rows.
        // If code matches, attempts is not incremented; if code differs, attempts is incremented atomically.
        const updateRows: { attempts: number; is_match: boolean }[] = await this.dataSource.query(
          `UPDATE otp_challenges
              SET attempts = CASE WHEN code_hash = $3 THEN attempts ELSE attempts + 1 END
            WHERE phone = $1
              AND purpose = $2
              AND expires_at > now()
              AND attempts < 3
            RETURNING attempts, (code_hash = $3) AS is_match`,
          [phone, purpose, expectedHash]
        );

        const rows: any[] = Array.isArray(updateRows) && Array.isArray(updateRows[0])
          ? updateRows[0]
          : (Array.isArray(updateRows) ? updateRows : []);

        if (rows.length > 0) {
          const row = rows[0];
          const isMatch = Boolean(row.is_match);
          const mem = this.store.get(key);
          if (mem) mem.attempts = Number(row.attempts);
          return isMatch;
        }

        // If no rows were updated, check whether challenge exists and is expired or locked out
        await this.consume(phone, purpose);
        return false;
      } catch {
        // Fallback to in-memory store
      }
    }

    const record = this.store.get(key);
    if (!record) return false;
    if (Date.now() > record.expiresAt || record.attempts >= 3) {
      this.store.delete(key);
      return false;
    }
    if (record.codeHash !== expectedHash) {
      record.attempts += 1;
      return false;
    }
    return true;
  }

  async consume(rawPhone: string, purpose: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    this.store.delete(phone + ':' + purpose);
    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query(`DELETE FROM otp_challenges WHERE phone = $1 AND purpose = $2`, [phone, purpose]);
      } catch {
        // ignore
      }
    }
  }

  async verify(rawPhone: string, purpose: string, code: string): Promise<boolean> {
    const ok = await this.peekVerify(rawPhone, purpose, code);
    if (!ok) return false;
    await this.consume(rawPhone, purpose);
    return true;
  }

  private async enforceRateLimit(phone: string): Promise<void> {
    const now = Date.now();
    const windowMs = 10 * 60 * 1000;
    const cooldownMs = 60 * 1000;

    // In-memory fallback when no DataSource is initialized (unit tests)
    if (!this.dataSource?.isInitialized) {
      const times = (this.requestTimes.get(phone) ?? []).filter((t) => now - t < windowMs);
      const lastTime = times.length > 0 ? times[times.length - 1] : 0;
      if (now - lastTime < cooldownMs) {
        throw new HttpException('Too many OTP requests; please wait before requesting another code', 429);
      }
      if (times.length >= 5) {
        throw new HttpException('Too many OTP requests; try again later', 429);
      }
      times.push(now);
      this.requestTimes.set(phone, times);
      return;
    }

    // Database atomic cooldown & rate-limit check across replicas (P5-B03 / PR4-01).
    // DB-005: the DELETE / check / INSERT sequence is serialized per phone with a
    // PostgreSQL advisory lock inside ONE explicit transaction, so N concurrent
    // requests cannot all read status='OK' before any of them inserts (previously
    // three independent implicit transactions on pooled connections).
    try {
      await withTx(this.dataSource, async (em) => {
        // Per-phone lock; the 'otp_rate:' namespace is distinct from the loyalty
        // ledger lock key (tenantId + ':' + phone) to avoid cross-feature aliasing.
        await em.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['otp_rate:' + phone]);

        await em.query(
          `DELETE FROM otp_rate_windows WHERE phone = $1 AND requested_at < now() - interval '10 minutes'`,
          [phone]
        );

        const statusRows: { status: string }[] = await em.query(
          `WITH recent AS (
             SELECT requested_at
             FROM otp_rate_windows
             WHERE phone = $1
             ORDER BY requested_at DESC
             LIMIT 1
           ),
           window_count AS (
             SELECT count(*) AS cnt
             FROM otp_rate_windows
             WHERE phone = $1 AND requested_at >= now() - interval '10 minutes'
           )
           SELECT
             CASE
               WHEN (SELECT requested_at FROM recent) > now() - interval '60 seconds' THEN 'COOLDOWN_ACTIVE'
               WHEN (SELECT cnt FROM window_count) >= 5 THEN 'RATE_LIMITED'
               ELSE 'OK'
             END AS status`,
          [phone]
        );

        const status = statusRows[0]?.status ?? 'OK';
        if (status === 'COOLDOWN_ACTIVE') {
          throw new HttpException('Too many OTP requests; please wait before requesting another code', 429);
        }
        if (status === 'RATE_LIMITED') {
          throw new HttpException('Too many OTP requests; try again later', 429);
        }

        await em.query(
          `INSERT INTO otp_rate_windows (phone, requested_at) VALUES ($1, now())`,
          [phone]
        );
      });
      return;
    } catch (err) {
      if (err instanceof HttpException) throw err;
    }

    // F-060: Fall back to in-memory rate limit if the DB query fails.
    const times = (this.requestTimes.get(phone) ?? []).filter((t) => now - t < windowMs);
    const lastTime = times.length > 0 ? times[times.length - 1] : 0;
    if (now - lastTime < cooldownMs) {
      throw new HttpException('Too many OTP requests; please wait before requesting another code', 429);
    }
    if (times.length >= 5) {
      throw new HttpException('Too many OTP requests; try again later', 429);
    }
    times.push(now);
    this.requestTimes.set(phone, times);
  }
}
