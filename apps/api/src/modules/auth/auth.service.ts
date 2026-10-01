import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface ResolvedIdentity {
  tenantId?: string;
  role: string;
}

// SEC-01: tenant identity is resolved server-side. A verified phone receives
// a tenant-scoped token only when a role_assignments row connects the user to
// an approved, non-deleted tenant. Nothing from the request body is trusted.
@Injectable()
export class AuthService {
  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  async resolveIdentity(phone: string): Promise<ResolvedIdentity> {
    if (!this.dataSource) {
      // No database (in-memory dev mode): no tenant identity is granted;
      // dev tenants are exercised via the middleware dev headers.
      return { role: 'customer' };
    }
    try {
      const rows: { tenant_id: string; role: string }[] = await this.dataSource.query(
        `SELECT ra.tenant_id::text AS tenant_id, ra.role::text AS role
         FROM role_assignments ra
         JOIN users u ON u.id = ra.user_id
         JOIN tenants t ON t.id = ra.tenant_id
         WHERE u.phone = $1
           AND t.status = 'approved'
           AND t.deleted_at IS NULL
         ORDER BY ra.created_at DESC
         LIMIT 1`,
        [phone]
      );
      if (rows.length > 0) {
        return { tenantId: rows[0].tenant_id, role: rows[0].role };
      }
    } catch (err) {
      console.error('[auth] identity lookup failed:', err instanceof Error ? err.message : String(err));
    }
    return { role: 'customer' };
  }

  // FR-AUTH-007: TOTP secret lookup for the 2FA check at OTP login.
  async getTotpSecret(phone: string): Promise<string | null> {
    if (!this.dataSource) return null;
    try {
      const rows: { totp_secret: string | null }[] = await this.dataSource.query(
        'SELECT totp_secret FROM users WHERE phone = $1',
        [phone]
      );
      return rows[0]?.totp_secret ?? null;
    } catch (err) {
      console.error('[auth] totp lookup failed:', err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  async setTotpSecret(phone: string, secret: string | null): Promise<void> {
    if (!this.dataSource) return;
    // Ensure the phone-OTP user row exists (enrollment may precede any
    // role assignment), then store the secret.
    await this.dataSource.query(
      `INSERT INTO users (id, phone, name)
       VALUES (gen_random_uuid(), $1, $2)
       ON CONFLICT (phone) DO UPDATE SET updated_at = now()`,
      [phone, phone]
    );
    await this.dataSource.query('UPDATE users SET totp_secret = $2, updated_at = now() WHERE phone = $1', [
      phone,
      secret
    ]);
  }
}
