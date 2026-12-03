import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { logJson } from '../../common/observability/json-log';
import { NotificationService } from '../notifications/notifications.service';
import { Login2faChallengeRepository } from './login-2fa-challenge.repository';

export interface ResolvedTenantMembership {
  tenantId: string;
  role: string;
  tenantName?: string;
  tenantSlug?: string;
}

export interface ResolvedIdentity {
  userId: string;
  phone: string;
  name: string;
  email: string | null;
  locale: string;
  tenantId?: string;
  role: string;
  isPlatformAdmin: boolean;
  memberships: ResolvedTenantMembership[];
}

/** SYS5-API-002: login-2FA challenge state — the salted code hash ONLY (the
 *  raw 6-digit code is never stored), plus the issuing user/tenant, the
 *  attempt counter and the expiry. */
export interface Login2faChallengeState {
  codeHash: string;
  salt: string;
  userId: string;
  phone: string;
  tenantId: string;
  role: string;
  attempts: number;
  expiresAt: number;
}

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
// SYS4-SEC-004: the customer storefront keeps its refresh token in an httpOnly
// cookie (BFF), but web-admin and web-dashboard remain bearer-token SPAs that
// persist the refresh token in JS-reachable localStorage. Until those surfaces
// are moved behind a BFF, shorten the refresh TTL for every non-customer
// (privileged) role so a stolen token has a far smaller window.
const CUSTOMER_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PRIVILEGED_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// FR-AUTH-LOGIN: 'remember me' OFF keeps the refresh window to a single day
// (session-scoped); ON uses the privileged 7-day window.
const SESSION_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;
// F-001: the seeded default '1234' hash — always rejected as "not configured"
// so a user whose PIN was never set must enroll through the OTP-gated flow.
const LEGACY_DEFAULT_1234_HASH = createHash('sha256').update('cm_pin_v1:1234').digest('hex');

export function hashManagerPin(pin: string, saltHex?: string): string {
  const salt = saltHex ?? randomBytes(16).toString('hex');
  const derived = scryptSync(pin, 'cm_pin_v2:' + salt, 32).toString('hex');
  return `scryptv1:${salt}:${derived}`;
}

export function verifyManagerPinHash(pin: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  if (storedHash.startsWith('scryptv1:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    const actualHex = scryptSync(pin, 'cm_pin_v2:' + salt, 32).toString('hex');
    const a = Buffer.from(actualHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
  // SEC-010 (6.39): legacy unsalted SHA-256 v1 hashes (including the seeded
  // default '1234') are no longer accepted — they are offline-crackable.
  // scripts/upgrade-legacy-pins.ts rehashes (or NULLs) any remaining rows
  // before this fallback's removal; the transparent on-verify rehash in
  // verifyManagerPin also migrates stragglers.
  return false;
}

function deterministicUuidFromPhone(phone: string): string {
  const hex = createHash('sha256').update('cm_user_v1:' + phone).digest('hex');
  return (
    hex.slice(0, 8) +
    '-' +
    hex.slice(8, 12) +
    '-4' +
    hex.slice(13, 16) +
    '-8' +
    hex.slice(17, 20) +
    '-' +
    hex.slice(20, 32)
  );
}

// SEC-01: tenant identity is resolved server-side. A verified phone receives
// a tenant-scoped token only when an active role_assignments row connects the
// user to an approved, non-deleted tenant.
@Injectable()
export class AuthService {
  private readonly inMemoryPins = new Map<string, string>();
  private readonly inMemoryPinLocks = new Map<string, { attempts: number; lockedUntil: number }>();
  private readonly inMemoryUserStatus = new Map<string, 'active' | 'blocked'>();
  private readonly inMemoryTotp = new Map<string, { active: string | null; pending: string | null; lastStep?: number }>();
  private readonly inMemoryRefresh = new Map<string, { userId: string; phone: string; tenantId?: string; expiresAt: number; revoked: boolean }>();
  // FR-AUTH-LOGIN: email-based 2FA challenges for the password login.
  // SYS5-API-002: persisted to Postgres (migration 089,
  // Login2faChallengeRepository) whenever a DataSource is attached; this
  // in-memory map is the fast path for no-DB runs (unit tests, in-memory dev)
  // and is kept in sync with the persisted row.
  private readonly inMemoryLogin2fa = new Map<string, Login2faChallengeState>();

  private readonly login2faRepo: Login2faChallengeRepository;

  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() @Inject(NotificationService) private readonly notifications?: NotificationService
  ) {
    this.login2faRepo = new Login2faChallengeRepository(this.dataSource);
  }

  async resolveIdentity(
    rawPhone: string,
    options?: { purpose?: string; preferredTenantId?: string }
  ): Promise<ResolvedIdentity> {
    const phone = normalizePhone(rawPhone);
    if (this.inMemoryUserStatus.get(phone) === 'blocked') {
      throw new HttpException({ code: 'USER_BLOCKED', message: 'User account is blocked' }, 403);
    }
    if (!this.dataSource?.isInitialized) {
      return {
        userId: deterministicUuidFromPhone(phone),
        phone,
        name: phone,
        email: null,
        locale: 'en',
        role: 'customer',
        isPlatformAdmin: false,
        memberships: []
      };
    }

    try {
      // Find existing user by exact or normalized phone so pre-invited staff (e.g. '0300...')
      // resolve to the same user row as '+92300...' (F-02, F-10, F-21, F-014).
      const existingUsers: {
        id: string;
        phone: string;
        name: string;
        email: string | null;
        locale: string;
        status: string;
        is_platform_admin: boolean;
      }[] = await this.dataSource.query(
        `SELECT id::text AS id, phone, COALESCE(name, phone) AS name, email,
                COALESCE(locale, 'en') AS locale,
                COALESCE(status::text, 'active') AS status,
                COALESCE(is_platform_admin, false) AS is_platform_admin
         FROM users
         WHERE phone = $1 OR phone = $2 OR normalize_pk_phone(phone) = $1
         ORDER BY created_at ASC
         LIMIT 1`,
        [phone, rawPhone]
      );

      let user = existingUsers[0];
      if (!user) {
        const userRows: typeof existingUsers = await this.dataSource.query(
          `INSERT INTO users (id, phone, name)
           VALUES (gen_random_uuid(), $1, $2)
           ON CONFLICT (phone) DO UPDATE SET updated_at = now()
           RETURNING id::text AS id, phone, COALESCE(name, phone) AS name, email,
                     COALESCE(locale, 'en') AS locale,
                     COALESCE(status::text, 'active') AS status,
                     COALESCE(is_platform_admin, false) AS is_platform_admin`,
          [phone, phone]
        );
        user = userRows[0];
      }

      if (user?.status === 'blocked') {
        throw new HttpException({ code: 'USER_BLOCKED', message: 'User account is blocked' }, 403);
      }

      // F-10: verifying a staff_invite OTP activates pending role_assignments for this user.
      if (options?.purpose === 'staff_invite') {
        await this.dataSource.query('SELECT platform_activate_staff_invites($1::uuid)', [user.id]);
      }

      const rows: { tenant_id: string; role: string; tenant_name: string; tenant_slug: string }[] =
        await this.dataSource.query(
          `SELECT tenant_id::text AS tenant_id, role::text AS role, tenant_name, tenant_slug
             FROM platform_user_memberships($1::uuid, $2::text)`,
          [user.id, options?.preferredTenantId ?? '']
        );

      const memberships: ResolvedTenantMembership[] = rows.map((r) => ({
        tenantId: r.tenant_id,
        role: r.role,
        tenantName: r.tenant_name,
        tenantSlug: r.tenant_slug
      }));

      if (memberships.length > 0) {
        return {
          userId: user.id,
          phone: user.phone,
          name: user.name,
          email: user.email,
          locale: user.locale,
          tenantId: memberships[0].tenantId,
          role: memberships[0].role,
          isPlatformAdmin: Boolean(user.is_platform_admin),
          memberships
        };
      }

      if (user.is_platform_admin) {
        return {
          userId: user.id,
          phone: user.phone,
          name: user.name,
          email: user.email,
          locale: user.locale,
          role: 'admin',
          isPlatformAdmin: true,
          memberships: []
        };
      }

      return {
        userId: user.id,
        phone: user.phone,
        name: user.name,
        email: user.email,
        locale: user.locale,
        role: 'customer',
        isPlatformAdmin: false,
        memberships: []
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      console.error('[auth] identity lookup failed:', err instanceof Error ? err.message : String(err));
      // SYS3-SEC-005: fail CLOSED outside development. The synthetic identity
      // here is only correct for the genuinely-uninitialized dev/test mode
      // (handled above, before any query). A DB outage during a real lookup
      // must 503 — never mint and sign a token for a non-DB-backed identity.
      if (process.env.NODE_ENV !== 'development') {
        throw new HttpException(
          { code: 'IDENTITY_LOOKUP_UNAVAILABLE', message: 'Identity lookup is temporarily unavailable' },
          503
        );
      }
      return {
        userId: deterministicUuidFromPhone(phone),
        phone,
        name: phone,
        email: null,
        locale: 'en',
        role: 'customer',
        isPlatformAdmin: false,
        memberships: []
      };
    }
  }

  async hasManagerPin(rawPhone: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    if (this.inMemoryPins.has(phone)) return true;
    if (!this.dataSource?.isInitialized) return false;
    try {
      const rows: { matched: boolean }[] = await this.dataSource.query(
        `SELECT EXISTS (
           SELECT 1 FROM users u
           WHERE (u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1)
             AND u.manager_pin_hash IS NOT NULL
             AND u.manager_pin_hash <> $2
         ) AS matched`,
        [phone, LEGACY_DEFAULT_1234_HASH]
      );
      return Boolean(rows[0]?.matched);
    } catch {
      return false;
    }
  }

  // F-17 / F-001: Set static 4-6 digit salted Manager PIN for owner/manager and clear lockout state.
  async setManagerPin(rawPhone: string, pin: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const pinHash = hashManagerPin(pin);
    this.inMemoryPins.set(phone, pinHash);
    this.inMemoryPinLocks.delete(phone);
    if (!this.dataSource?.isInitialized) return;
    const updated = await this.dataSource.query(
      `UPDATE users
       SET manager_pin_hash = $2,
           pin_failed_attempts = 0,
           pin_locked_until = NULL,
           updated_at = now()
       WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1
       RETURNING id`,
      [phone, pinHash]
    );
    const updatedRows = Array.isArray(updated?.[0]) ? updated[0] : updated;
    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      await this.dataSource.query(
        `INSERT INTO users (id, phone, name, manager_pin_hash, pin_failed_attempts, pin_locked_until)
         VALUES (gen_random_uuid(), $1, $2, $3, 0, NULL)
         ON CONFLICT (phone) DO UPDATE
           SET manager_pin_hash = EXCLUDED.manager_pin_hash,
               pin_failed_attempts = 0,
               pin_locked_until = NULL,
               updated_at = now()`,
        [phone, phone, pinHash]
      );
    }
  }

  // P3-C01 / P5-B01: Check whether a phone belongs to an active owner, manager, or platform admin
  // (rejecting staff-only users and storefront customers from minting elevation tokens via OTP).
  // Strictly enforces tenant scoping and removes unconditional in-memory bypasses.
  async isManagerOrOwner(rawPhone: string, tenantId?: string, callerRole?: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    if (!this.dataSource?.isInitialized) {
      return callerRole !== 'staff' && callerRole !== 'customer';
    }
    try {
      const rows: { ok: boolean }[] = await this.dataSource.query(
        `SELECT platform_is_manager_or_owner($1, NULLIF($2, '')::uuid) AS ok`,
        [phone, tenantId ?? '']
      );
      if (rows[0]?.ok) return true;
      // If the caller is a staff or customer identity, an unassigned phone cannot self-elevate.
      if (callerRole === 'staff' || callerRole === 'customer') return false;
      // Dev harnesses with synthetic owner phones (DEV_AUTH_ENABLED) may pass
      // when no database-backed authorization applies.
      return process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true';
    } catch {
      return false;
    }
  }

  // F-17 / P5-B01 / F-001: Verify static 4-6 digit Manager PIN strictly against the specified manager/owner user.
  // Enforces 5-attempt lockout, removes default '1234' fallback, and removes tenant-wide user-ignoring fallback.
  async verifyManagerPin(rawPhone: string, pin: string, tenantId?: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    if (!phone) return false;

    const nowMs = Date.now();
    const memLock = this.inMemoryPinLocks.get(phone);
    if (memLock && memLock.lockedUntil > nowMs) {
      throw new HttpException(
        { code: 'PIN_LOCKED', message: 'Manager PIN is temporarily locked due to too many failed attempts' },
        429
      );
    }

    const recordMemFailure = () => {
      const current = this.inMemoryPinLocks.get(phone);
      const nextAttempts = (current && current.lockedUntil <= nowMs ? current.attempts : 0) + 1;
      const lockedUntil = nextAttempts >= PIN_MAX_ATTEMPTS ? nowMs + PIN_LOCKOUT_MS : 0;
      this.inMemoryPinLocks.set(phone, { attempts: nextAttempts, lockedUntil });
    };

    if (!this.dataSource?.isInitialized) {
      const stored = this.inMemoryPins.get(phone);
      if (verifyManagerPinHash(pin, stored)) {
        this.inMemoryPinLocks.delete(phone);
        return true;
      }
      recordMemFailure();
      return false;
    }

    try {
      const userRows: {
        id: string;
        manager_pin_hash: string | null;
        pin_failed_attempts: number;
        is_locked: boolean;
        authorized_role: boolean;
      }[] = await this.dataSource.query(
        `SELECT id::text AS id, manager_pin_hash,
                pin_failed_attempts, is_locked, authorized_role
           FROM platform_authorized_pin_user($1, NULLIF($2, '')::uuid, $3)`,
        [phone, tenantId ?? null, process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true']
      );

      const user = userRows[0];
      if (!user) {
        recordMemFailure();
        return false;
      }

      if (user.is_locked) {
        throw new HttpException(
          { code: 'PIN_LOCKED', message: 'Manager PIN is temporarily locked due to too many failed attempts' },
          429
        );
      }

      const memHash = this.inMemoryPins.get(phone);
      const matched =
        Boolean(user.authorized_role) &&
        (verifyManagerPinHash(pin, user.manager_pin_hash) || verifyManagerPinHash(pin, memHash));

      if (matched) {
        this.inMemoryPinLocks.delete(phone);
        await this.dataSource.query(
          `UPDATE users SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = $1::uuid`,
          [user.id]
        );
        // Cycle-1 hardening: transparently re-hash legacy v1 (unsalted
        // SHA-256) PINs to salted scrypt v2 on next successful verify.
        // SEC-010 (6.39): awaited so a failed upgrade is visible, not silently
        // swallowed (the old fire-and-forget could leave a crackable legacy
        // hash in place with no trace).
        if (user.manager_pin_hash && !user.manager_pin_hash.startsWith('scryptv1:')) {
          await this.setManagerPin(phone, pin).catch((err) =>
            // AUD-C1-005: route through logJson so the phone-key redaction applies.
            logJson('error', 'PIN_REHASH_FAILED', {
              type: 'PIN_REHASH_FAILED',
              phone,
              error: err instanceof Error ? err.message : String(err)
            })
          );
        }
        return true;
      }

      recordMemFailure();
      await this.dataSource.query(
        `UPDATE users
            SET pin_failed_attempts = COALESCE(pin_failed_attempts, 0) + 1,
                pin_locked_until = CASE
                  WHEN COALESCE(pin_failed_attempts, 0) + 1 >= $2 THEN now() + interval '15 minutes'
                  ELSE pin_locked_until
                END
          WHERE id = $1::uuid`,
        [user.id, PIN_MAX_ATTEMPTS]
      );
      return false;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      return false;
    }
  }

  // F-02: Issue & rotate refresh tokens persisted in PostgreSQL refresh_sessions.
  /** FR-AUTH-LOGIN: scryptv1 password verification (same format the seeding
   *  uses — 'scryptv1:<salt>:<derived>' over 'cm_pin_v2:<salt>'). */
  verifyPasswordHash(password: string, storedHash: string | null | undefined): boolean {
    if (!storedHash || !storedHash.startsWith('scryptv1:')) return false;
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    const actualHex = scryptSync(password, 'cm_pin_v2:' + salt, 32).toString('hex');
    const a = Buffer.from(actualHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** FR-AUTH-LOGIN: password check + EMAIL 2FA challenge (no SMS). The code
   *  is delivered through the email channel only; dev builds also surface a
   *  devCode so the flow is testable until the SMTP gateway lands.
   *
   *  SYS5-API-001: the user is looked up DIRECTLY by phone/email — never via
   *  resolveIdentity, which auto-provisions user rows (an email identifier
   *  would be INSERTed into the varchar(20) phone column -> 503, and an
   *  unknown phone would mint a junk user row before the password was even
   *  checked). Unknown identifiers now return 401 and nothing is inserted.
   *
   *  SYS5-API-002: the challenge (salted code hash only) is persisted to
   *  Postgres via Login2faChallengeRepository (migration 089). Email delivery
   *  requires NOTIFY_GATEWAY_URL (or GATEWAY_URL) in production — without one
   *  the notification gateway fails closed and a warning is logged here.
   *
   *  SYS5-API-003: the notification is sent TRANSIENTLY — the raw 6-digit
   *  code exists only for the inline dispatch and is never persisted in
   *  notifications.payload.
   *
   *  SYS5-API-006: devCode is double-gated (development AND DEV_AUTH_ENABLED)
   *  exactly like OtpService. */
  async requestLogin2fa(
    identifier: string,
    password: string
  ): Promise<{ challengeId: string; expiresInSeconds: number; emailMasked: string; devCode?: string }> {
    const id = (identifier ?? '').trim();
    if (!id || !password) {
      throw new HttpException({ code: 'INVALID_CREDENTIALS', message: 'Identifier and password are required' }, 401);
    }
    const phone = normalizePhone(id);
    if (this.inMemoryUserStatus.get(phone) === 'blocked') {
      throw new HttpException({ code: 'USER_BLOCKED', message: 'User account is blocked' }, 403);
    }
    // SYS5-API-001: direct READ-ONLY lookup by phone OR email — no
    // resolveIdentity (which auto-provisions), no INSERT, ever. An unknown
    // identifier 401s below without touching the users table.
    let userRows: {
      id: string;
      phone: string;
      email: string | null;
      status: string;
      password_hash: string | null;
    }[] = [];
    if (this.dataSource?.isInitialized) {
      try {
        userRows = await this.dataSource.query(
          `SELECT id::text AS id, phone, email,
                  COALESCE(status::text, 'active') AS status,
                  password_hash
             FROM users
            WHERE phone = $1 OR email = $2 OR normalize_pk_phone(phone) = $1
            ORDER BY created_at ASC
            LIMIT 1`,
          [phone, id]
        );
      } catch (err) {
        // Fail closed outside development exactly like resolveIdentity: a
        // real lookup failure 503s instead of skipping authentication. (The
        // old 503 — an email identifier INSERTed into varchar(20) — is gone.)
        if (process.env.NODE_ENV !== 'development') {
          throw new HttpException(
            { code: 'IDENTITY_LOOKUP_UNAVAILABLE', message: 'Login is temporarily unavailable' },
            503
          );
        }
        userRows = [];
      }
    }
    const user = userRows[0];
    if (!user || !this.verifyPasswordHash(password, user.password_hash)) {
      throw new HttpException({ code: 'INVALID_CREDENTIALS', message: 'Invalid identifier or password' }, 401);
    }
    if (user.status === 'blocked') {
      throw new HttpException({ code: 'USER_BLOCKED', message: 'User account is blocked' }, 403);
    }
    const email = user.email;
    if (!email || !email.includes('@')) {
      throw new HttpException({ code: 'EMAIL_NOT_CONFIGURED', message: 'No email on file for two-factor delivery' }, 403);
    }
    // SECURITY DEFINER reader (migration 088): the role_assignments
    // FORCE-RLS policy has no public path, so the membership lookup runs
    // through the definer like the other platform_* readers.
    const mrows: { tenant_id: string; role: string }[] = this.dataSource?.isInitialized
      ? await this.dataSource.query(
          'SELECT tenant_id::text AS tenant_id, role FROM platform_user_primary_membership($1::uuid)',
          [user.id]
        )
      : [];
    const member = mrows[0];
    if (!member || !['owner', 'manager', 'staff'].includes(member.role)) {
      throw new HttpException({ code: 'STAFF_ROLE_REQUIRED', message: 'This app signs in shop staff; customer accounts use the storefront' }, 403);
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(16).toString('hex');
    const codeHash = createHash('sha256').update('cm_login2fa_v1:' + salt + ':' + code).digest('hex');
    const challengeId = randomUUID();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    const challenge: Login2faChallengeState = {
      codeHash, salt, userId: user.id, phone, tenantId: member.tenant_id, role: member.role, attempts: 0, expiresAt
    };
    this.inMemoryLogin2fa.set(challengeId, challenge);
    // SYS5-API-002: persist the challenge (salted hash only — never the code).
    if (this.dataSource?.isInitialized) {
      try {
        await this.login2faRepo.save({ challengeId, ...challenge });
      } catch (err) {
        // The in-memory entry keeps single-instance dev/tests working if the
        // table is missing; log loudly so the gap is visible.
        logJson('warn', 'LOGIN_2FA_PERSIST_FAILED', {
          type: 'LOGIN_2FA_PERSIST_FAILED',
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    // SYS5-API-002: the gateway fails closed in production when unconfigured
    // (notifications rows marked failed); surface that state here as well.
    if (process.env.NODE_ENV === 'production' && !process.env.NOTIFY_GATEWAY_URL && !process.env.GATEWAY_URL) {
      logJson('warn', 'LOGIN_2FA_GATEWAY_MISSING', {
        type: 'LOGIN_2FA_GATEWAY_MISSING',
        message: 'NOTIFY_GATEWAY_URL is not configured — login-2FA emails cannot be delivered'
      });
    }
    // Email channel only — no SMS.
    try {
      const delivery = await this.notifications?.send({
        tenantId: member.tenant_id,
        channel: 'email',
        template: 'login_2fa',
        recipient: email,
        // SYS5-API-003: TRANSIENT dispatch — the raw code rides only this
        // inline send and is never written to notifications.payload.
        transient: true,
        payload: { code, minutes: '10' }
      });
      if (delivery && delivery.status === 'failed') {
        logJson('warn', 'LOGIN_2FA_EMAIL_DISPATCH_FAILED', {
          type: 'LOGIN_2FA_EMAIL_DISPATCH_FAILED',
          reason: delivery.error ?? 'notification gateway unavailable'
        });
      }
    } catch {
      /* best-effort in dev — the challenge still issues */
    }
    const mask = email.replace(/^(.).*(@.*)$/, '$1***$2');
    // SYS5-API-006: devCode double-gated (development AND DEV_AUTH_ENABLED)
    // exactly like OtpService — never in test, staging or production.
    const includeDevCode = process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true';
    return {
      challengeId,
      expiresInSeconds: 600,
      emailMasked: mask,
      ...(includeDevCode ? { devCode: code } : {})
    };
  }

  /** FR-AUTH-LOGIN: verify the email 2FA code + issue the session (remember
   *  me ON -> the 7-day privileged refresh; OFF -> a 24h session refresh).
   *
   *  SYS5-API-002: with a live DB the persisted row (migration 089) is
   *  authoritative — attempts are counted in Postgres and the challenge
   *  survives restarts. The in-memory map stays the fast path when no
   *  DataSource is attached or the row is absent (challenge issued before
   *  the table existed). A DB lookup FAILURE fails closed (503) outside
   *  development instead of silently falling back to memory. */
  async verifyLogin2fa(
    challengeId: string,
    code: string,
    rememberMe: boolean
  ): Promise<{ refreshToken: string; user: { id: string; phone: string; role: string; tenant_id: string } }> {
    let ch: Login2faChallengeState | undefined = this.inMemoryLogin2fa.get(challengeId);
    if (this.dataSource?.isInitialized) {
      try {
        const row = await this.login2faRepo.find(challengeId);
        if (row) {
          ch = {
            codeHash: row.codeHash,
            salt: row.salt,
            userId: row.userId,
            phone: row.phone,
            tenantId: row.tenantId,
            role: row.role,
            attempts: row.attempts,
            expiresAt: row.expiresAt
          };
        }
      } catch (err) {
        if (process.env.NODE_ENV !== 'development') {
          console.error('[auth] 2FA challenge lookup failed:', err instanceof Error ? err.message : String(err));
          throw new HttpException(
            { code: 'LOGIN_2FA_UNAVAILABLE', message: 'Two-factor verification is temporarily unavailable' },
            503
          );
        }
        // development only: fall back to the in-memory entry
      }
    }
    if (!ch || Date.now() > ch.expiresAt) {
      this.inMemoryLogin2fa.delete(challengeId);
      if (this.dataSource?.isInitialized) {
        await this.login2faRepo.delete(challengeId).catch(() => undefined);
      }
      throw new HttpException({ code: 'LOGIN_CHALLENGE_EXPIRED', message: 'Two-factor challenge expired; sign in again' }, 401);
    }
    if (ch.attempts >= 5) {
      this.inMemoryLogin2fa.delete(challengeId);
      if (this.dataSource?.isInitialized) {
        await this.login2faRepo.delete(challengeId).catch(() => undefined);
      }
      throw new HttpException({ code: 'LOGIN_TOO_MANY_ATTEMPTS', message: 'Too many attempts; sign in again' }, 429);
    }
    const actual = createHash('sha256').update('cm_login2fa_v1:' + ch.salt + ':' + (code ?? '')).digest('hex');
    const a = Buffer.from(actual, 'hex');
    const b = Buffer.from(ch.codeHash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      ch.attempts += 1;
      this.inMemoryLogin2fa.set(challengeId, ch);
      if (this.dataSource?.isInitialized) {
        await this.login2faRepo.incrementAttempts(challengeId).catch(() => undefined);
      }
      throw new HttpException({ code: 'LOGIN_CODE_INVALID', message: 'Invalid two-factor code' }, 401);
    }
    this.inMemoryLogin2fa.delete(challengeId);
    if (this.dataSource?.isInitialized) {
      await this.login2faRepo.delete(challengeId).catch(() => undefined);
    }
    const refresh = await this.issueRefreshTokenWithTtl(
      ch.userId, ch.phone, ch.tenantId, ch.role,
      rememberMe ? PRIVILEGED_REFRESH_TTL_MS : SESSION_REFRESH_TTL_MS
    );
    return {
      refreshToken: refresh,
      // SYS5-XSYS-007: snake_case, matching /auth/otp/verify and /auth/refresh.
      user: { id: ch.userId, phone: ch.phone, role: ch.role, tenant_id: ch.tenantId }
    };
  }

  async issueRefreshToken(
    userId: string,
    phone: string,
    tenantId?: string,
    role = 'customer'
  ): Promise<string> {
    const isPrivileged = role !== 'customer';
    return this.issueRefreshTokenWithTtl(
      userId, phone, tenantId, role,
      isPrivileged ? PRIVILEGED_REFRESH_TTL_MS : CUSTOMER_REFRESH_TTL_MS
    );
  }

  async issueRefreshTokenWithTtl(
    userId: string,
    phone: string,
    tenantId: string | undefined,
    role: string,
    ttlMs: number
  ): Promise<string> {
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update('cm_rt_v1:' + rawToken).digest('hex');
    // SYS4-SEC-004: privileged surfaces (admin console, shop dashboard) keep
    // their refresh token in localStorage, so their refresh window is shorter
    // than the customer storefront's httpOnly-cookie token.
    const isPrivileged = role !== 'customer';
    const expiresAtMs = Date.now() + ttlMs;
    this.inMemoryRefresh.set(tokenHash, {
      userId,
      phone,
      tenantId,
      expiresAt: expiresAtMs,
      revoked: false
    });
    if (isPrivileged) {
      // Device-alert telemetry: a privileged refresh token minted to a
      // localStorage-bearing surface is the highest-value theft target, so its
      // issuance/rotation is emitted for operators to correlate with device
      // logins (role/user/tenant only — the raw token is never logged).
      logJson('warn', 'PRIVILEGED_REFRESH_ISSUED', {
        type: 'PRIVILEGED_REFRESH_ISSUED',
        role,
        user_id: userId,
        tenant_id: tenantId ?? null
      });
    }
    if (this.dataSource?.isInitialized) {
      try {
        await this.dataSource.query(
          `INSERT INTO refresh_sessions (user_id, tenant_id, role, token_hash, expires_at)
           VALUES ($1::uuid, $2::uuid, $3, $4, to_timestamp($5 / 1000.0))`,
          [userId, tenantId ?? null, role || 'customer', tokenHash, expiresAtMs]
        );
      } catch {
        // ignore if user_id is synthetic in tests
      }
    }
    return rawToken;
  }

  async setUserStatus(rawPhone: string, status: 'active' | 'blocked'): Promise<void> {
    const phone = normalizePhone(rawPhone);
    this.inMemoryUserStatus.set(phone, status);
    if (status === 'blocked') {
      for (const entry of this.inMemoryRefresh.values()) {
        if (entry.phone === phone || entry.userId === rawPhone) entry.revoked = true;
      }
    }
    if (!this.dataSource?.isInitialized) return;
    try {
      const updated = await this.dataSource.query(
        `UPDATE users
            SET status = $2::user_status,
                updated_at = now()
          WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1
          RETURNING id::text AS id`,
        [phone, status]
      );
      const rows: { id: string }[] = Array.isArray(updated?.[0]) ? updated[0] : updated;
      if (status === 'blocked' && Array.isArray(rows)) {
        for (const r of rows) {
          await this.revokeRefreshToken(undefined, r.id);
        }
      }
    } catch {
      // ignore
    }
  }

  async rotateRefreshToken(
    rawToken: string,
    preferredTenantId?: string
  ): Promise<{ identity: ResolvedIdentity; refreshToken: string } | null> {
    const tokenHash = createHash('sha256').update('cm_rt_v1:' + rawToken).digest('hex');
    const memEntry = this.inMemoryRefresh.get(tokenHash);
    if (this.dataSource?.isInitialized) {
      try {
        const result = await this.dataSource.query(
          `UPDATE refresh_sessions rs
           SET revoked_at = now()
           FROM users u
           WHERE rs.user_id = u.id
             AND rs.token_hash = $1
             AND rs.revoked_at IS NULL
             AND rs.expires_at > now()
           RETURNING rs.id::text AS id, rs.user_id::text AS user_id, rs.tenant_id::text AS tenant_id, u.phone, COALESCE(u.status::text, 'active') AS status`,
          [tokenHash]
        );
        const rows: { id: string; user_id: string; tenant_id: string | null; phone: string; status: string }[] =
          Array.isArray(result?.[0]) ? result[0] : result;
        if (Array.isArray(rows) && rows.length > 0) {
          if (memEntry) memEntry.revoked = true;
          const row = rows[0];
          if (row.status === 'blocked') {
            throw new HttpException({ code: 'USER_BLOCKED', message: 'User account is blocked' }, 403);
          }
          const identity = await this.resolveIdentity(row.phone, {
            preferredTenantId: preferredTenantId ?? row.tenant_id ?? undefined
          });
          const nextRefresh = await this.issueRefreshToken(
            identity.userId,
            identity.phone,
            identity.tenantId,
            identity.role
          );
          return { identity, refreshToken: nextRefresh };
        }
        // qa-18 (6.17): the DB is authoritative when reachable. A SUCCESSFUL
        // UPDATE that matched zero rows means the token is unknown, already
        // revoked, or expired in refresh_sessions — reject immediately instead
        // of falling back to the in-memory map (whose expiry state can lag the
        // DB, e.g. after a DB-side expiry). Mark the memory entry revoked so a
        // later DB outage can never resurrect a DB-dead session.
        if (memEntry) memEntry.revoked = true;
        // SYS3-SEC-003: distinguish "already revoked" (a reuse/compromise
        // signal) from "unknown/expired". A token that WAS revoked means it
        // was already used or logged out, yet is being presented again —
        // treat that as token theft and revoke the whole session family.
        const reuseRows: { user_id: string; was_revoked: boolean }[] = await this.dataSource.query(
          `SELECT rs.user_id::text AS user_id, (rs.revoked_at IS NOT NULL) AS was_revoked
             FROM refresh_sessions rs
            WHERE rs.token_hash = $1`,
          [tokenHash]
        );
        const reuse = Array.isArray(reuseRows?.[0]) ? reuseRows[0] : reuseRows;
        if (Array.isArray(reuse) && reuse.length > 0 && reuse[0]?.was_revoked) {
          await this.revokeRefreshToken(undefined, reuse[0].user_id);
          // AUD-C1-005: route through logJson so the redaction rules apply.
          logJson('warn', 'REFRESH_TOKEN_REUSE', {
            type: 'REFRESH_TOKEN_REUSE',
            user_id: reuse[0].user_id
          });
          throw new HttpException(
            { code: 'REFRESH_REUSED', message: 'Refresh token reuse detected; all sessions for this account were revoked' },
            401
          );
        }
        return null;
      } catch (err) {
        if (err instanceof HttpException) throw err;
        // Fall back to the in-memory map ONLY when the DB query threw — never
        // on a successful zero-row result (qa-18).
      }
    }

    if (!memEntry || memEntry.revoked || memEntry.expiresAt < Date.now()) return null;
    memEntry.revoked = true;
    const identity = await this.resolveIdentity(memEntry.phone, {
      preferredTenantId: preferredTenantId ?? memEntry.tenantId
    });
    const nextRefresh = await this.issueRefreshToken(
      identity.userId,
      identity.phone,
      identity.tenantId,
      identity.role
    );
    return { identity, refreshToken: nextRefresh };
  }

  async revokeRefreshToken(rawToken?: string, userId?: string): Promise<void> {
    if (rawToken) {
      const tokenHash = createHash('sha256').update('cm_rt_v1:' + rawToken).digest('hex');
      const mem = this.inMemoryRefresh.get(tokenHash);
      if (mem) mem.revoked = true;
      if (this.dataSource?.isInitialized) {
        try {
          await this.dataSource.query(`UPDATE refresh_sessions SET revoked_at = now() WHERE token_hash = $1`, [tokenHash]);
        } catch {
          // ignore
        }
      }
    }
    if (userId) {
      for (const entry of this.inMemoryRefresh.values()) {
        if (entry.userId === userId) entry.revoked = true;
      }
      if (this.dataSource?.isInitialized) {
        try {
          await this.dataSource.query(
            `UPDATE refresh_sessions SET revoked_at = now() WHERE user_id = $1::uuid AND revoked_at IS NULL`,
            [userId]
          );
        } catch {
          // ignore
        }
      }
    }
  }

  // APIDB-005: TOTP lookups are security decisions and must fail closed.
  // Outside development a DB failure throws 503 so 2FA is never silently skipped;
  // development keeps the fallback for local runs where the users table is
  // missing. One retry runs on a fresh pooled connection, absorbing transient
  // pool/connection errors.
  private async totpLookup<T>(sql: string, params: unknown[], label: string, fallback: T): Promise<T> {
    if (!this.dataSource?.isInitialized) return fallback;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return (await this.dataSource!.query(sql, params)) as T;
      } catch (err) {
        lastErr = err;
      }
    }
    console.error(`[auth] ${label}:`, lastErr instanceof Error ? lastErr.message : String(lastErr));
    if (process.env.NODE_ENV === 'development') {
      return fallback;
    }
    throw new HttpException(
      { code: 'TOTP_UNAVAILABLE', message: 'Two-factor authentication is temporarily unavailable' },
      503
    );
  }

  // FR-AUTH-007: TOTP secret lookup for the 2FA check at OTP login.
  async getTotpSecret(rawPhone: string): Promise<string | null> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    const rows = await this.totpLookup<{ totp_secret: string | null }[]>(
      'SELECT totp_secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
      [phone],
      'totp lookup failed',
      []
    );
    // AUD-C4-007: fall back to process memory ONLY when the query returned no
    // row (the in-process/dev store). A row that EXISTS with totp_secret NULL
    // is the deliberate out-of-band reset state — consulting the stale
    // in-memory secret there would re-demand a code for a discarded factor.
    const row = rows[0];
    return row ? row.totp_secret : (mem?.active ?? null);
  }

  async getTotpStatus(rawPhone: string): Promise<{ enabled: boolean; pending: boolean }> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    if (!this.dataSource?.isInitialized) {
      return { enabled: Boolean(mem?.active), pending: Boolean(mem?.pending) };
    }
    try {
      const rows: { totp_secret: string | null; pending_totp_secret: string | null }[] = await this.dataSource.query(
        'SELECT totp_secret, pending_totp_secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
        [phone]
      );
      const r = rows[0];
      return {
        enabled: Boolean(r?.totp_secret),
        pending: Boolean(r?.pending_totp_secret)
      };
    } catch {
      return { enabled: Boolean(mem?.active), pending: Boolean(mem?.pending) };
    }
  }

  async getPendingOrActiveTotpSecret(rawPhone: string): Promise<string | null> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    const rows = await this.totpLookup<{ secret: string | null }[]>(
      'SELECT COALESCE(pending_totp_secret, totp_secret) AS secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
      [phone],
      'totp pending lookup failed',
      []
    );
    // AUD-C4-007: same distinction as getTotpSecret — a present row with NULL
    // secrets is the reset state, not a cache miss.
    const row = rows[0];
    return row ? row.secret : (mem?.pending ?? mem?.active ?? null);
  }

  // AUD-C2-005: read the active and pending secrets separately so callers can
  // require proof of the CURRENT factor before a pending one replaces it.
  // Fails closed via totpLookup (503 outside development); development keeps
  // the in-memory fallback.
  async getTotpState(rawPhone: string): Promise<{ active: string | null; pending: string | null }> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    const rows = await this.totpLookup<{ active: string | null; pending: string | null }[]>(
      `SELECT totp_secret AS active, pending_totp_secret AS pending
         FROM users
        WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1
        ORDER BY created_at ASC
        LIMIT 1`,
      [phone],
      'totp state lookup failed',
      []
    );
    // AUD-C4-007: a present row is authoritative even when its columns are
    // NULL (out-of-band reset). Only a missing row falls back to memory.
    const row = rows[0];
    return {
      active: row ? row.active : (mem?.active ?? null),
      pending: row ? row.pending : (mem?.pending ?? null)
    };
  }

  // ADM-01 / DB-001: single-shot gate state for platform-admin token
  // issuance. Same fail-closed semantics as getTotpState.
  async getPlatformAdminTotpState(rawPhone: string): Promise<{ active: string | null; pending: string | null }> {
    return this.getTotpState(rawPhone);
  }

  // ADM-01: is the account a platform admin? Used by /auth/2fa/disable to
  // return a clean 403 (PLATFORM_ADMIN_TOTP_REQUIRED) instead of letting the
  // 036 CHECK constraint surface as a raw 500. Fail-closed via totpLookup.
  async getPlatformAdminFlag(rawPhone: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    const rows = await this.totpLookup<{ is_platform_admin: boolean }[]>(
      `SELECT COALESCE(is_platform_admin, false) AS is_platform_admin
         FROM users
        WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1
        ORDER BY created_at ASC
        LIMIT 1`,
      [phone],
      'platform admin flag lookup failed',
      []
    );
    return Boolean(rows[0]?.is_platform_admin);
  }

  async setTotpSecret(rawPhone: string, secret: string | null): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const prev = this.inMemoryTotp.get(phone) ?? { active: null, pending: null };
    if (secret === null) {
      this.inMemoryTotp.set(phone, { active: null, pending: null, lastStep: undefined });
    } else {
      this.inMemoryTotp.set(phone, { active: prev.active, pending: secret, lastStep: prev.lastStep });
    }
    if (!this.dataSource?.isInitialized) return;
    const existing: { id: string }[] = await this.dataSource.query(
      'SELECT id::text AS id FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
      [phone]
    );
    if (existing.length === 0) {
      await this.dataSource.query(
        `INSERT INTO users (id, phone, name)
         VALUES (gen_random_uuid(), $1, $2)
         ON CONFLICT (phone) DO UPDATE SET updated_at = now()`,
        [phone, phone]
      );
    }
    if (secret === null) {
      await this.dataSource.query(
        'UPDATE users SET totp_secret = NULL, pending_totp_secret = NULL, totp_last_step = NULL, updated_at = now() WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1',
        [phone]
      );
    } else {
      // F-015: Store only pending_totp_secret during /2fa/enroll; do NOT activate totp_secret
      // until the user proves QR scan possession via /2fa/verify (confirmTotpSecret).
      await this.dataSource.query(
        `UPDATE users
         SET pending_totp_secret = $2,
             updated_at = now()
         WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1`,
        [phone, secret]
      );
    }
  }

  // AUD-C2-005: promote a pending secret ONLY when the caller passes the exact
  // pending secret whose code it just verified. The conditional UPDATE means a
  // concurrent re-enroll between verify and confirm cannot promote an
  // unverified secret. The optional argument is retained for callers that have
  // already proven possession out-of-band (legacy path); new callers must pass
  // the verified pending secret.
  // AUD-C5-003: in-band signal for the out-of-band reset (access JWTs are
  // stateless and cannot be revoked). While the reset stamp is fresh with a
  // pending secret outstanding, enroll2fa must not let a stolen access token
  // overwrite the operator-relayed one-time secret.
  async hasPendingResetEnrollment(rawPhone: string): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    if (!this.dataSource?.isInitialized) return false;
    try {
      const rows = await this.totpLookup<{ totp_reset_at: Date | null; pending_totp_secret: string | null }[]>(
        'SELECT totp_reset_at, pending_totp_secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
        [phone],
        'totp reset marker lookup failed',
        []
      );
      return Boolean(rows[0]?.totp_reset_at && rows[0]?.pending_totp_secret);
    } catch {
      return false;
    }
  }

  async confirmTotpSecret(rawPhone: string, verifiedPendingSecret?: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const prev = this.inMemoryTotp.get(phone);
    if (prev) {
      const mayPromote =
        verifiedPendingSecret === undefined
          ? Boolean(prev.pending ?? prev.active)
          : prev.pending !== null && prev.pending !== undefined && prev.pending === verifiedPendingSecret;
      if (mayPromote) {
        this.inMemoryTotp.set(phone, {
          active: verifiedPendingSecret === undefined ? (prev.pending ?? prev.active) : prev.pending,
          pending: null,
          lastStep: prev.lastStep
        });
      }
    }
    if (!this.dataSource?.isInitialized) return;
    try {
      if (verifiedPendingSecret === undefined) {
        await this.dataSource.query(
          `UPDATE users
           SET totp_secret = COALESCE(pending_totp_secret, totp_secret),
               pending_totp_secret = NULL,
               totp_reset_at = NULL,
               updated_at = now()
           WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1`,
          [phone]
        );
      } else {
        await this.dataSource.query(
          `UPDATE users
           SET totp_secret = $2,
               pending_totp_secret = NULL,
               totp_reset_at = NULL,
               updated_at = now()
           WHERE (phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1)
             AND pending_totp_secret = $2`,
          [phone, verifiedPendingSecret]
        );
      }
    } catch {
      // ignore
    }
  }

  // F-084: Reject replayed TOTP codes within the same/earlier 30s time step on OTP login.
  async checkAndRecordTotpStep(rawPhone: string, step: number): Promise<boolean> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    if (mem?.lastStep !== undefined && step <= mem.lastStep) {
      return false;
    }
    if (this.dataSource?.isInitialized) {
      try {
        const res = await this.dataSource.query(
          `UPDATE users
              SET totp_last_step = $2,
                  updated_at = now()
            WHERE (phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1)
              AND (totp_last_step IS NULL OR totp_last_step < $2)
            RETURNING id`,
          [phone, step]
        );
        const rows = Array.isArray(res?.[0]) ? res[0] : res;
        if (Array.isArray(rows) && rows.length === 0) {
          return false;
        }
      } catch (err) {
        // APIDB-005: fail closed outside development. No retry here: retrying
        // an UPDATE whose outcome is ambiguous (connection died after the
        // server applied it) could hit the totp_last_step < $2 guard, return
        // 0 rows and falsely report TOTP_REPLAYED for a first-use code.
        if (process.env.NODE_ENV !== 'development') {
          console.error('[auth] totp step recording failed:', err instanceof Error ? err.message : String(err));
          throw new HttpException(
            { code: 'TOTP_UNAVAILABLE', message: 'Two-factor authentication is temporarily unavailable' },
            503
          );
        }
        // fallback to in-memory tracking (development only)
      }
    }
    this.inMemoryTotp.set(phone, {
      active: mem?.active ?? null,
      pending: mem?.pending ?? null,
      lastStep: step
    });
    return true;
  }
}
