import { HttpException, Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// BR-10 / FR-AUTH-005 / F-17 / F-18 / P4-H01: PIN re-verification for sensitive operations.
// Accepts either a static 4-6 digit hashed Manager PIN (set by shop owner/manager)
// or a purpose-scoped 6-digit OTP (pos_sensitive), and issues a short-lived,
// single-use elevation token bound to the caller's tenant and persisted in PostgreSQL.
@Injectable()
export class PinService implements OnModuleInit {
  // AUD-C1-007: jti -> expiry epoch ms. Elevation tokens live 300s, so a
  // consumed jti only needs to be remembered until the token can no longer
  // verify (JWT exp). Storing the expiry lets pruneConsumed() lazily evict
  // entries, mirroring the OTP store's expired-entry cleanup, instead of
  // leaking one UUID per PIN-gated operation for the process lifetime.
  private readonly consumedJtis = new Map<string, number>();
  private static readonly CONSUMED_TTL_MS = 300_000;
  // Keep entries a little past the JWT exp so a consumed jti is never evicted
  // while clock skew could still let the token verify.
  private static readonly CONSUMED_TTL_MARGIN_MS = 60_000;

  constructor(
    private readonly otp: OtpService,
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  /** Delete consumed jtis whose token has expired (they can no longer verify). */
  private pruneConsumed(now = Date.now()): void {
    for (const [jti, expiresAt] of this.consumedJtis) {
      if (expiresAt <= now) this.consumedJtis.delete(jti);
    }
  }

  private isConsumed(jti: string, now = Date.now()): boolean {
    this.pruneConsumed(now);
    return this.consumedJtis.has(jti);
  }

  private markConsumed(jti: string, payloadExp: unknown, now = Date.now()): void {
    const tokenExpiryMs =
      typeof payloadExp === 'number' && Number.isFinite(payloadExp) && payloadExp > 0
        ? payloadExp * 1000
        : now + PinService.CONSUMED_TTL_MS;
    this.consumedJtis.set(jti, tokenExpiryMs + PinService.CONSUMED_TTL_MARGIN_MS);
  }

  async onModuleInit(): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    try {
      const rows: { jti: string }[] = await this.dataSource.query(
        `SELECT jti FROM elevation_tokens WHERE consumed_at IS NOT NULL AND expires_at > now()`
      );
      for (const r of rows) {
        // Unconsumed-at-seed rows are known-unexpired; remember each for the
        // full token lifetime from now (safe upper bound; pruned after).
        if (r.jti) this.markConsumed(r.jti, undefined);
      }
    } catch {
      // ignore if table not yet migrated
    }
  }

  async verify(
    rawPhone: string,
    pin: string,
    purpose: string,
    tenantId?: string,
    callerRole?: string
  ): Promise<string> {
    const phone = normalizePhone(rawPhone);
    const devPin = process.env.DEV_ELEVATION_PIN;
    const isAuthorizedManager = await this.auth.isManagerOrOwner(phone, tenantId, callerRole);
    const devAccepted =
      process.env.NODE_ENV === 'development' &&
      process.env.DEV_AUTH_ENABLED === 'true' &&
      !!devPin &&
      devPin === pin &&
      isAuthorizedManager;

    // P3-C01: OTP fallback for pos_sensitive elevation must belong to an owner/manager/admin.
    // Check OTP challenge before static PIN so valid 6-digit OTPs do not increment static PIN failure counters.
    const otpAccepted =
      !devAccepted && isAuthorizedManager
        ? await this.otp.verify(phone, purpose, pin)
        : false;

    const managerPinAccepted =
      !devAccepted && !otpAccepted
        ? await this.auth.verifyManagerPin(phone, pin, tenantId)
        : false;

    if (!devAccepted && !managerPinAccepted && !otpAccepted) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired PIN/code' }, 401);
    }

    const jti = randomUUID();
    const validTenantUuid = tenantId && UUID_RE.test(tenantId) ? tenantId : null;
    if (this.dataSource?.isInitialized) {
      await this.dataSource.query(
        `INSERT INTO elevation_tokens (jti, tenant_id, purpose, expires_at)
         VALUES ($1, $2::uuid, $3, now() + interval '5 minutes')`,
        [jti, validTenantUuid, purpose]
      );
    }

    return this.jwt.sign(
      {
        jti,
        sub: phone,
        tenant_id: tenantId ?? null,
        elev: true,
        typ: 'elevation',
        purpose
      },
      { expiresIn: '300s' as unknown as number }
    );
  }

  // F-18: True only for a valid, unexpired, purpose-matching, unconsumed elevation token.
  // When `consume = false`, validates without burning the token yet (so business
  // precondition errors like 409 ALREADY_VOIDED / RETURN_QTY_EXCEEDED do not burn the token
  // before `consumeElevation` is called).
  checkElevation(token: string | undefined, purpose: string, tenantId?: string, consume = true): boolean {
    if (!token) return false;
    try {
      const payload = this.jwt.verify(token) as Record<string, unknown>;
      if (payload.elev !== true || payload.purpose !== purpose || typeof payload.sub !== 'string') {
        return false;
      }
      // P3-H04: Enforce strict tenant matching when tenantId is specified, including rejecting null tenant_id tokens.
      if (tenantId && payload.tenant_id !== tenantId) {
        return false;
      }
      const jti = typeof payload.jti === 'string' && payload.jti.length > 0 ? payload.jti : undefined;
      if (!jti) {
        return false;
      }
      if (this.isConsumed(jti)) {
        return false;
      }
      if (consume) {
        this.markConsumed(jti, payload.exp);
        if (this.dataSource?.isInitialized) {
          void this.dataSource
            .query(`UPDATE elevation_tokens SET consumed_at = now() WHERE jti = $1 AND consumed_at IS NULL`, [jti])
            .catch(() => undefined);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  // P4-H01: Asynchronous elevation check backed by atomic PostgreSQL consumption so
  // single-use elevation tokens cannot be replayed across API restarts or replicas.
  async checkElevationAsync(
    token: string | undefined,
    purpose: string,
    tenantId?: string,
    consume = true
  ): Promise<boolean> {
    if (!token) return false;
    try {
      const payload = this.jwt.verify(token) as Record<string, unknown>;
      if (payload.elev !== true || payload.purpose !== purpose || typeof payload.sub !== 'string') {
        return false;
      }
      if (tenantId && payload.tenant_id !== tenantId) {
        return false;
      }
      const jti = typeof payload.jti === 'string' && payload.jti.length > 0 ? payload.jti : undefined;
      if (!jti) {
        return false;
      }
      if (this.isConsumed(jti)) {
        return false;
      }
      if (this.dataSource?.isInitialized) {
        if (consume) {
          const rawUpdated = await this.dataSource.query(
            `UPDATE elevation_tokens
                SET consumed_at = now()
              WHERE jti = $1
                AND consumed_at IS NULL
                AND expires_at > now()
              RETURNING jti`,
            [jti]
          );
          const updated: { jti: string }[] = Array.isArray(rawUpdated?.[0]) ? rawUpdated[0] : (Array.isArray(rawUpdated) ? rawUpdated : []);
          if (updated.length === 0) {
            this.markConsumed(jti, payload.exp);
            return false;
          }
          this.markConsumed(jti, payload.exp);
          return true;
        } else {
          const rows: { jti: string; consumed_at: string | null; valid: boolean }[] = await this.dataSource.query(
            `SELECT jti, consumed_at, (consumed_at IS NULL AND expires_at > now()) AS valid
               FROM elevation_tokens
              WHERE jti = $1`,
            [jti]
          );
          if (rows.length === 0 || !rows[0].valid) {
            this.markConsumed(jti, payload.exp);
            return false;
          }
          return true;
        }
      }
      if (consume) {
        this.markConsumed(jti, payload.exp);
      }
      return true;
    } catch {
      return false;
    }
  }
}
