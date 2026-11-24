import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';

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

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;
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
  // Reject legacy unsalted default '1234' seed hash (F-001)
  if (storedHash === LEGACY_DEFAULT_1234_HASH) {
    return false;
  }
  const legacy = createHash('sha256').update('cm_pin_v1:' + pin).digest('hex');
  return legacy === storedHash;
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

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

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
        await this.dataSource.query(
          `UPDATE role_assignments
           SET invite_status = 'active'
           WHERE user_id = $1 AND COALESCE(invite_status, 'active') = 'pending'`,
          [user.id]
        );
      }

      const rows: { tenant_id: string; role: string; tenant_name: string; tenant_slug: string }[] =
        await this.dataSource.query(
          `SELECT ra.tenant_id::text AS tenant_id,
                  ra.role::text AS role,
                  t.name AS tenant_name,
                  t.slug AS tenant_slug
           FROM role_assignments ra
           JOIN tenants t ON t.id = ra.tenant_id
           WHERE ra.user_id = $1
             AND COALESCE(ra.invite_status, 'active') = 'active'
             AND t.status = 'approved'
             AND t.deleted_at IS NULL
           ORDER BY CASE WHEN ra.tenant_id::text = $2 THEN 0 ELSE 1 END, ra.created_at DESC`,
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
      const rows: {
        user_exists: boolean;
        is_admin: boolean;
        has_manager_pin: boolean;
        is_tenant_manager: boolean;
        has_any_role: boolean;
        is_customer: boolean;
      }[] = await this.dataSource.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM users u
             WHERE u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1
           ) AS user_exists,
           EXISTS (
             SELECT 1 FROM users u
             WHERE (u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1)
               AND COALESCE(u.is_platform_admin, false) = true
           ) AS is_admin,
           EXISTS (
             SELECT 1 FROM users u
             WHERE (u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1)
               AND u.manager_pin_hash IS NOT NULL
           ) AS has_manager_pin,
           EXISTS (
             SELECT 1 FROM users u
             JOIN role_assignments ra ON ra.user_id = u.id
             WHERE (u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1)
               AND ra.role::text IN ('owner', 'manager')
               AND COALESCE(ra.invite_status, 'active') = 'active'
               AND ($2::text IS NULL OR $2::text = '' OR ra.tenant_id::text = $2::text)
           ) AS is_tenant_manager,
           EXISTS (
             SELECT 1 FROM users u
             JOIN role_assignments ra ON ra.user_id = u.id
             WHERE u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1
           ) AS has_any_role,
           EXISTS (
             SELECT 1 FROM customers c
             WHERE (c.phone = $1 OR normalize_pk_phone(c.phone) = $1)
               AND ($2::text IS NULL OR $2::text = '' OR c.tenant_id::text = $2::text)
           ) AS is_customer`,
        [phone, tenantId ?? '']
      );
      const r = rows[0];
      if (!r) return false;
      if (r.is_admin || r.is_tenant_manager) return true;
      // If the phone has role_assignments (e.g. 'staff') but is not an owner/manager, reject.
      if (r.has_any_role) return false;
      // If the phone has an explicitly configured manager_pin_hash (and is not a staff-only user),
      // allow only if no specific tenant was requested (global elevation) or if user is admin/tenant manager.
      if (r.has_manager_pin) {
        if (tenantId) return r.is_admin || r.is_tenant_manager;
        return true;
      }
      // If the phone belongs to a customer record, reject.
      if (r.is_customer) return false;
      // If the caller is a staff or customer identity, an unassigned phone cannot self-elevate.
      if (callerRole === 'staff' || callerRole === 'customer') return false;
      // In development with DEV_AUTH_ENABLED=true, allow synthetic owner dev phones used by test harnesses.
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
        `SELECT u.id::text AS id,
                u.manager_pin_hash,
                COALESCE(u.pin_failed_attempts, 0) AS pin_failed_attempts,
                (u.pin_locked_until IS NOT NULL AND u.pin_locked_until > now()) AS is_locked,
                (
                  COALESCE(u.is_platform_admin, false) = true
                  OR NOT EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id = u.id)
                  OR EXISTS (
                    SELECT 1 FROM role_assignments ra
                    WHERE ra.user_id = u.id
                      AND ra.role::text IN ('owner', 'manager')
                      AND COALESCE(ra.invite_status, 'active') = 'active'
                      AND ($2::text IS NULL OR $2::text = '' OR ra.tenant_id::text = $2::text)
                  )
                ) AS authorized_role
           FROM users u
          WHERE (u.phone = $1 OR normalize_pk_phone(u.phone) = $1 OR u.id::text = $1)
            AND COALESCE(u.status::text, 'active') = 'active'
          ORDER BY u.created_at ASC
          LIMIT 1`,
        [phone, tenantId ?? null]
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
  async issueRefreshToken(
    userId: string,
    phone: string,
    tenantId?: string,
    role = 'customer'
  ): Promise<string> {
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update('cm_rt_v1:' + rawToken).digest('hex');
    const expiresAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
    this.inMemoryRefresh.set(tokenHash, {
      userId,
      phone,
      tenantId,
      expiresAt: expiresAtMs,
      revoked: false
    });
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
      } catch (err) {
        if (err instanceof HttpException) throw err;
        // fallback to in-memory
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

  // FR-AUTH-007: TOTP secret lookup for the 2FA check at OTP login.
  async getTotpSecret(rawPhone: string): Promise<string | null> {
    const phone = normalizePhone(rawPhone);
    const mem = this.inMemoryTotp.get(phone);
    if (!this.dataSource?.isInitialized) return mem?.active ?? null;
    try {
      const rows: { totp_secret: string | null }[] = await this.dataSource.query(
        'SELECT totp_secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
        [phone]
      );
      return rows[0]?.totp_secret ?? mem?.active ?? null;
    } catch (err) {
      console.error('[auth] totp lookup failed:', err instanceof Error ? err.message : String(err));
      return mem?.active ?? null;
    }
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
    if (!this.dataSource?.isInitialized) return mem?.pending ?? mem?.active ?? null;
    try {
      const rows: { secret: string | null }[] = await this.dataSource.query(
        'SELECT COALESCE(pending_totp_secret, totp_secret) AS secret FROM users WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1 ORDER BY created_at ASC LIMIT 1',
        [phone]
      );
      return rows[0]?.secret ?? mem?.pending ?? mem?.active ?? null;
    } catch (err) {
      console.error('[auth] totp pending lookup failed:', err instanceof Error ? err.message : String(err));
      return mem?.pending ?? mem?.active ?? null;
    }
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

  async confirmTotpSecret(rawPhone: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const prev = this.inMemoryTotp.get(phone);
    if (prev) {
      this.inMemoryTotp.set(phone, {
        active: prev.pending ?? prev.active,
        pending: null,
        lastStep: prev.lastStep
      });
    }
    if (!this.dataSource?.isInitialized) return;
    try {
      await this.dataSource.query(
        `UPDATE users
         SET totp_secret = COALESCE(pending_totp_secret, totp_secret),
             pending_totp_secret = NULL,
             updated_at = now()
         WHERE phone = $1 OR normalize_pk_phone(phone) = $1 OR id::text = $1`,
        [phone]
      );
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
      } catch {
        // fallback to in-memory tracking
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
