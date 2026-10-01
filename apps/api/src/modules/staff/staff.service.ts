import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OtpService } from '../auth/otp.service';

export interface StaffRecord {
  userId: string;
  phone: string;
  name: string;
  role: string;
}

// FR-AUTH-003: owner-managed staff. role_assignments is the source of truth
// for staff roles (migration 016 grants the app role the needed DML).
@Injectable()
export class StaffService {
  constructor(
    private readonly otp: OtpService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource
  ) {}

  private get db(): DataSource {
    if (!this.dataSource) throw new HttpException('STAFF_UNAVAILABLE', 503);
    return this.dataSource;
  }

  async list(tenantId: string): Promise<StaffRecord[]> {
    const rows: { user_id: string; phone: string; name: string; role: string }[] = await this.db.query(
      `SELECT ra.user_id::text AS user_id, u.phone, u.name, ra.role::text AS role
       FROM role_assignments ra
       JOIN users u ON u.id = ra.user_id
       WHERE ra.tenant_id = $1
       ORDER BY ra.created_at ASC`,
      [tenantId]
    );
    return rows.map((r) => ({ userId: r.user_id, phone: r.phone, name: r.name, role: r.role }));
  }

  // Invites (or updates) a staff member and issues the staff_invite OTP.
  async invite(tenantId: string, phone: string, role: 'staff' | 'owner', name?: string): Promise<{ userId: string; phone: string; role: string; devCode?: string }> {
    const db = this.db;
    const userRows: { id: string }[] = await db.query(
      `INSERT INTO users (id, phone, name)
       VALUES (gen_random_uuid(), $1, COALESCE(NULLIF($2, ''), $3))
       ON CONFLICT (phone) DO UPDATE SET updated_at = now()
       RETURNING id`,
      [phone, name ?? '', phone]
    );
    const userId = userRows[0].id;
    await db.query(
      `INSERT INTO role_assignments (user_id, tenant_id, role)
       VALUES ($1, $2, $3::role_name)
       ON CONFLICT (user_id, tenant_id) DO UPDATE SET role = EXCLUDED.role`,
      [userId, tenantId, role]
    );
    const otp = this.otp.request(phone, 'staff_invite');
    return { userId, phone, role, devCode: otp.devCode };
  }

  async updateRole(tenantId: string, userId: string, role: 'staff' | 'owner'): Promise<StaffRecord> {
    const rows: { user_id: string; phone: string; name: string; role: string }[] = await this.db.query(
      `UPDATE role_assignments SET role = $3::role_name
       WHERE user_id = $1 AND tenant_id = $2
       RETURNING user_id::text AS user_id`,
      [userId, tenantId, role]
    );
    if (!rows || rows.length === 0) throw new HttpException('STAFF_NOT_FOUND', 404);
    const all = await this.list(tenantId);
    const found = all.find((s) => s.userId === userId);
    if (!found) throw new HttpException('STAFF_NOT_FOUND', 404);
    return found;
  }

  async remove(tenantId: string, userId: string, actorId: string): Promise<void> {
    const rows: { phone: string }[] = await this.db.query(
      `SELECT u.phone FROM users u WHERE u.id = $1`,
      [userId]
    );
    if (rows.length > 0 && rows[0].phone === actorId) {
      throw new HttpException({ code: 'CANNOT_REMOVE_SELF', message: 'Owners cannot remove their own role' }, 409);
    }
    const result: unknown[] = await this.db.query(
      'DELETE FROM role_assignments WHERE user_id = $1 AND tenant_id = $2 RETURNING user_id',
      [userId, tenantId]
    );
    if (!result || result.length === 0) throw new HttpException('STAFF_NOT_FOUND', 404);
  }
}
