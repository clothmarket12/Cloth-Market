import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { AuthService } from '../auth/auth.service';
import { OtpService } from '../auth/otp.service';
import { BillingRepository } from '../billing/billing.repository';

export interface StaffRecord {
  userId: string;
  phone: string;
  name: string;
  role: string;
  inviteStatus?: string;
}

// FR-AUTH-003: owner-managed staff. role_assignments is the source of truth
// for staff roles (migration 016 grants the app role the needed DML).
@Injectable()
export class StaffService {
  constructor(
    private readonly otp: OtpService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly billing?: BillingRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private get db(): DataSource {
    if (!this.dataSource) throw new HttpException('STAFF_UNAVAILABLE', 503);
    return this.dataSource;
  }

  async list(tenantId: string): Promise<StaffRecord[]> {
    const rows: { user_id: string; phone: string; name: string; role: string; invite_status: string }[] = await this.db.query(
      `SELECT user_id::text AS user_id, phone, name, role, invite_status
         FROM platform_list_staff($1::uuid)`,
      [tenantId]
    );
    return rows.map((r) => ({
      userId: r.user_id,
      phone: r.phone,
      name: r.name,
      role: r.role,
      inviteStatus: r.invite_status
    }));
  }

  // Invites (or updates) a staff member and issues the staff_invite OTP.
  async invite(
    tenantId: string,
    phone: string,
    role: 'staff' | 'manager' | 'owner',
    name?: string
  ): Promise<{ userId: string; phone: string; role: string; devCode?: string }> {
    const db = this.db;
    const norm = normalizePhone(phone);
    const existing: { id: string; phone: string }[] = await db.query(
      `SELECT id::text AS id, phone FROM users
       WHERE phone = $1 OR phone = $2 OR normalize_pk_phone(phone) = $2
       ORDER BY created_at ASC
       LIMIT 1`,
      [phone, norm]
    );

    const currentStaff = await this.list(tenantId);
    const alreadyMember = existing.length > 0 && currentStaff.some((s) => s.userId === existing[0].id);

    // F-024: Enforce subscription plan staff limit when inviting a new member.
    if (!alreadyMember && this.billing) {
      const sub = await this.billing.getSubscription(tenantId);
      if (sub) {
        const plans = await this.billing.listPlans();
        const plan = plans.find((p) => p.id === sub.planId);
        const maxStaff = plan?.limits?.staff;
        if (typeof maxStaff === 'number' && maxStaff > 0 && currentStaff.length >= maxStaff) {
          throw new HttpException(
            {
              code: 'PLAN_LIMIT_EXCEEDED',
              message: `Staff limit (${maxStaff}) reached for your ${plan?.name ?? 'current'} plan`
            },
            403
          );
        }
      }
    }

    // Request OTP first so rate-limit rejections do not leave half-created memberships.
    const otp = await this.otp.request(phone, 'staff_invite');

    let userId: string;
    if (existing.length > 0) {
      userId = existing[0].id;
    } else {
      const userRows: { id: string }[] = await db.query(
        `INSERT INTO users (id, phone, name)
         VALUES (gen_random_uuid(), $1, COALESCE(NULLIF($2, ''), $3))
         ON CONFLICT (phone) DO UPDATE SET updated_at = now()
         RETURNING id::text AS id`,
        [phone, name ?? '', phone]
      );
      userId = userRows[0].id;
    }

    await db.query('SELECT platform_staff_invite_upsert($1::uuid, $2::uuid, $3::role_name)', [
      userId,
      tenantId,
      role
    ]);
    return { userId, phone, role, devCode: otp.devCode };
  }

  async updateRole(
    tenantId: string,
    userId: string,
    role: 'staff' | 'manager' | 'owner',
    actorId?: string
  ): Promise<StaffRecord> {
    if (role !== 'owner' && actorId && userId === actorId) {
      const owners: { cnt: string }[] = await this.db.query(
        'SELECT platform_staff_owner_count($1::uuid, $2::uuid)::text AS cnt',
        [tenantId, userId]
      );
      if (Number(owners[0]?.cnt ?? 0) === 0) {
        throw new HttpException(
          { code: 'LAST_OWNER_REQUIRED', message: 'Cannot demote the last owner of a shop' },
          409
        );
      }
    }
    const rows: { updated: boolean }[] = await this.db.query(
      'SELECT platform_staff_update_role($1::uuid, $2::uuid, $3::role_name) AS updated',
      [userId, tenantId, role]
    );
    if (!rows?.[0]?.updated) throw new HttpException('STAFF_NOT_FOUND', 404);
    // F-024: Revoke refresh tokens on role change so the user must re-authenticate with updated role.
    await this.auth?.revokeRefreshToken(undefined, userId);
    const all = await this.list(tenantId);
    const found = all.find((s) => s.userId === userId);
    if (!found) throw new HttpException('STAFF_NOT_FOUND', 404);
    return found;
  }

  async remove(tenantId: string, userId: string, actorId: string): Promise<void> {
    if (userId === actorId) {
      throw new HttpException({ code: 'CANNOT_REMOVE_SELF', message: 'Owners cannot remove their own role' }, 409);
    }
    const rows: { phone: string }[] = await this.db.query(
      `SELECT u.phone FROM users u WHERE u.id = $1`,
      [userId]
    );
    if (rows.length > 0 && (rows[0].phone === actorId || normalizePhone(rows[0].phone) === normalizePhone(actorId))) {
      throw new HttpException({ code: 'CANNOT_REMOVE_SELF', message: 'Owners cannot remove their own role' }, 409);
    }
    const result: { deleted: boolean }[] = await this.db.query(
      'SELECT platform_staff_delete($1::uuid, $2::uuid) AS deleted',
      [userId, tenantId]
    );
    if (!result?.[0]?.deleted) throw new HttpException('STAFF_NOT_FOUND', 404);
    // F-024: Immediately revoke active refresh sessions for the removed staff member.
    await this.auth?.revokeRefreshToken(undefined, userId);
  }
}
