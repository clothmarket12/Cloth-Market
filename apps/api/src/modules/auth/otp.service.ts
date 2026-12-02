import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withTx } from '../../database/tx-context';
import { logJson } from '../../common/observability/json-log';
import { SmsGatewayService, type SmsSender } from '../notifications/sms-gateway.service';

interface OtpRecord {
  codeHash: string;
  purpose: string;
  expiresAt: number;
  attempts: number;
}

// SYS3-SEC-004: hard per-phone daily send budget. The per-phone window limit
// (5/10min) and the per-IP strict tier (20/min) do not bound a distributed
// attacker rotating source IPs against a single victim; this cap bounds the
// SMS cost any one phone can incur per day regardless of source IP. CAPTCHA /
// proof-of-work remain out of scope and are recorded as a residual-risk owner
// decision in the runbook (docs/Deployment-Runbook.md §8 Security hardening).
const OTP_DAILY_SEND_LIMIT = 20;
const OTP_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

// DB-018: key the OTP code hash so a DB dump alone cannot brute-force the
// 6-digit code space (the old sha256('cm_otp_v1:' + code) was trivially
// invertible offline). The key is a domain-separated HMAC derived from
// JWT_SECRET (already boot-validated for strength in production by
// runtime-env.ts); dev/test fall back to the dev secret. Binding phone +
// purpose means the same code hashes differently across challenges.
function otpHmacKey(): Buffer {
  const secret = process.env.JWT_SECRET ?? 'dev-secret-change-me-at-least-32-chars-long';
  return createHmac('sha256', secret).update('cm_otp_hmac_v1').digest();
}

function hashOtpCode(phone: string, purpose: string, code: string): string {
  return createHmac('sha256', otpHmacKey()).update(`${phone}:${purpose}:${code}`).digest('hex');
}

// SEC-011: the console SMS seam moved into SmsGatewayService (its dev/test
// fallback). See modules/notifications/sms-gateway.service.ts.

@Injectable()
export class OtpService {
  private readonly store = new Map<string, OtpRecord>();
  private readonly requestTimes = new Map<string, number[]>();
  /** Exact requested_at of the newest rate-window row this service inserted, for rollback. */
  private readonly insertedWindowTimes = new Map<string, string>();

  constructor(
    @Inject(SmsGatewayService) private readonly sms: SmsSender,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  async request(rawPhone: string, purpose: string): Promise<{ expiresIn: number; devCode?: string }> {
    const phone = normalizePhone(rawPhone);
    await this.enforceRateLimit(phone);
    // F-084: randomInt upper bound is exclusive, so use 1000000 to include 999999.
    const code = String(randomInt(100000, 1000000));
    const codeHash = hashOtpCode(phone, purpose, code);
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

    // SEC-011: fail loud — an OTP that was never delivered must not return the
    // success-shaped { expiresIn: 300 }. Roll the challenge (and the rate-limit
    // slot it consumed) back so the user can retry immediately, then surface a
    // 502 so callers (staff invite, storefront login, mobile) know the SMS did
    // not go out.
    try {
      await this.sms.send(phone, 'Your ClothMarket verification code is ' + code);
    } catch (err) {
      await this.rollbackChallenge(phone, purpose);
      const reason = err instanceof Error ? err.message : String(err);
      // AUD-C1-005: route through logJson so the phone-key redaction applies.
      logJson('error', 'OTP_SMS_SEND_FAILED', {
        type: 'OTP_SMS_SEND_FAILED',
        phone,
        purpose,
        error: reason
      });
      throw new HttpException(
        { code: 'SMS_SEND_FAILED', message: 'Could not deliver the verification code; please try again' },
        502
      );
    }
    // AUD-C2-008: the send succeeded, so this request's rate-window timestamp
    // is no longer needed by rollbackChallenge. Delete it to keep the map
    // bounded (a later request overwrites the entry before any future rollback
    // could read it).
    this.insertedWindowTimes.delete(phone);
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
    const expectedHash = hashOtpCode(phone, purpose, code);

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
    // DB-018: constant-time compare on the hex digests (both fixed 64 chars).
    const stored = Buffer.from(record.codeHash, 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    if (stored.length !== expected.length || !timingSafeEqual(stored, expected)) {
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

  /**
   * AUD-C1-004: charge a failed second-factor (TOTP) attempt to the same
   * purpose-scoped SMS challenge that already enforces the 3-attempt lockout.
   * Without this, a valid SMS code enabled unlimited TOTP guessing for its
   * full 5-minute validity (peekVerify leaves attempts untouched when the SMS
   * code matches). Once attempts reaches 3 the existing `attempts < 3` guard
   * in peekVerify rejects the challenge, so the user must request a fresh OTP.
   */
  async recordFailedTotpAttempt(rawPhone: string, purpose: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const key = phone + ':' + purpose;

    if (this.dataSource?.isInitialized) {
      try {
        const updated: { attempts: number }[] = await this.dataSource.query(
          `UPDATE otp_challenges
              SET attempts = attempts + 1
            WHERE phone = $1
              AND purpose = $2
              AND expires_at > now()
              AND attempts < 3
          RETURNING attempts`,
          [phone, purpose]
        );
        // Drivers differ on whether a multi-row result is nested (same
        // tolerant unwrap as peekVerify).
        const rows: { attempts: number }[] =
          Array.isArray(updated) && Array.isArray(updated[0])
            ? (updated[0] as unknown as { attempts: number }[])
            : (updated as unknown as { attempts: number }[]);
        if (rows.length === 0) {
          // Challenge is gone, expired or already locked out; keep the
          // in-memory mirror unusable so a DB hiccup cannot resurrect it.
          this.store.delete(key);
          return;
        }
        const mem = this.store.get(key);
        if (mem) mem.attempts = Number(rows[0].attempts);
        return;
      } catch {
        // Fall back to the in-memory store when the table is unavailable.
      }
    }

    const record = this.store.get(key);
    if (!record) return;
    if (Date.now() > record.expiresAt || record.attempts >= 3) {
      this.store.delete(key);
      return;
    }
    record.attempts += 1;
  }

  /**
   * SEC-011: a failed SMS send must not leave a verifiable challenge behind
   * (a delivered-but-ACK-lost code is removed too; the user simply retries)
   * and must not burn a rate-limit slot for an outage the shop caused.
   *
   * The rate-window rollback deletes by the exact requested_at this request
   * inserted (captured via RETURNING). In the DB-failure fallback path
   * (enforceRateLimit swallowed the DB error and used the in-memory limiter),
   * no DB row exists for this request, so the captured-timestamp delete
   * removes nothing and the max(requested_at) fallback is NOT used — deleting
   * a previous request's row would free a slot this request never consumed.
   */
  private async rollbackChallenge(phone: string, purpose: string): Promise<void> {
    this.store.delete(phone + ':' + purpose);
    const times = this.requestTimes.get(phone);
    if (times && times.length > 0) times.pop();
    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query(
          `DELETE FROM otp_challenges WHERE phone = $1 AND purpose = $2`,
          [phone, purpose]
        );
        const exact = this.insertedWindowTimes.get(phone);
        if (exact) {
          await this.dataSource.query(
            `DELETE FROM otp_rate_windows WHERE phone = $1 AND requested_at = $2::timestamptz`,
            [phone, exact]
          );
          this.insertedWindowTimes.delete(phone);
        }
      } catch {
        // best-effort cleanup; the challenge expires on its own in 5 minutes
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
      const daily = (this.requestTimes.get(phone) ?? []).filter((t) => now - t < OTP_DAILY_WINDOW_MS);
      const lastTime = daily.length > 0 ? daily[daily.length - 1] : 0;
      if (now - lastTime < cooldownMs) {
        throw new HttpException('Too many OTP requests; please wait before requesting another code', 429);
      }
      const times = daily.filter((t) => now - t < windowMs);
      if (times.length >= 5) {
        throw new HttpException('Too many OTP requests; try again later', 429);
      }
      if (daily.length >= OTP_DAILY_SEND_LIMIT) {
        // SYS3-SEC-004: an exhaustion is an abuse signal the operator must
        // see — structured alert in addition to the 429.
        logJson('warn', 'OTP_DAILY_LIMIT_EXHAUSTED', {
          phone: '[REDACTED]',
          limit: OTP_DAILY_SEND_LIMIT,
          windowMs: OTP_DAILY_WINDOW_MS
        });
        throw new HttpException({ code: 'OTP_DAILY_LIMIT', message: 'Daily verification-code limit reached; try again tomorrow' }, 429);
      }
      daily.push(now);
      this.requestTimes.set(phone, daily);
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

        // SYS3-SEC-004: prune at the DAILY horizon (with 1h margin) so the
        // 24-hour budget below actually observes a full day of history. The
        // 60s cooldown and the 5-per-10-minute window filter independently
        // from the same table.
        await em.query(
          `DELETE FROM otp_rate_windows WHERE phone = $1 AND requested_at < now() - interval '25 hours'`,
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

        // SYS3-SEC-004: hard daily per-phone budget — the prune above keeps
        // 25h of history so this count observes a full 24-hour day.
        const dailyRows: { cnt: string | number }[] = await em.query(
          `SELECT count(*)::bigint AS cnt FROM otp_rate_windows
            WHERE phone = $1 AND requested_at >= now() - interval '24 hours'`,
          [phone]
        );
        if (Number(dailyRows?.[0]?.cnt ?? 0) >= OTP_DAILY_SEND_LIMIT) {
          logJson('warn', 'OTP_DAILY_LIMIT_EXHAUSTED', {
            phone: '[REDACTED]',
            limit: OTP_DAILY_SEND_LIMIT,
            windowMs: OTP_DAILY_WINDOW_MS
          });
          throw new HttpException({ code: 'OTP_DAILY_LIMIT', message: 'Daily verification-code limit reached; try again tomorrow' }, 429);
        }

        // SEC-011: RETURNING requested_at lets rollbackChallenge free exactly
        // this request's slot on a failed SMS send (no collateral delete).
        const inserted: { requested_at: Date | string }[] = await em.query(
          `INSERT INTO otp_rate_windows (phone, requested_at) VALUES ($1, now()) RETURNING requested_at`,
          [phone]
        );
        const ts = inserted?.[0]?.requested_at;
        this.insertedWindowTimes.set(phone, ts instanceof Date ? ts.toISOString() : String(ts));
      });
      return;
    } catch (err) {
      if (err instanceof HttpException) throw err;
    }

    // F-060: Fall back to in-memory rate limit if the DB query fails.
    const daily = (this.requestTimes.get(phone) ?? []).filter((t) => now - t < OTP_DAILY_WINDOW_MS);
    const lastTime = daily.length > 0 ? daily[daily.length - 1] : 0;
    if (now - lastTime < cooldownMs) {
      throw new HttpException('Too many OTP requests; please wait before requesting another code', 429);
    }
    const times = daily.filter((t) => now - t < windowMs);
    if (times.length >= 5) {
      throw new HttpException('Too many OTP requests; try again later', 429);
    }
    if (daily.length >= OTP_DAILY_SEND_LIMIT) {
      throw new HttpException({ code: 'OTP_DAILY_LIMIT', message: 'Daily verification-code limit reached; try again tomorrow' }, 429);
    }
    daily.push(now);
    this.requestTimes.set(phone, daily);
  }
}
