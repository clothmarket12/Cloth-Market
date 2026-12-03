// SYS5-API-002: persisted login-2FA challenge store (migration 089).
// The raw 6-digit code is NEVER stored anywhere — the table holds only the
// salted SHA-256 hash, the issuing user/tenant/role, the attempt counter and
// the expiry. The in-memory map in AuthService remains the fast path for
// no-DataSource runs; whenever a DataSource is attached this repository is
// the authoritative store for issue/verify/consume.
import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface Login2faChallengeRow {
  challengeId: string;
  codeHash: string;
  salt: string;
  userId: string;
  phone: string;
  tenantId: string;
  role: string;
  attempts: number;
  /** epoch ms */
  expiresAt: number;
}

@Injectable()
export class Login2faChallengeRepository {
  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  private get initialized(): boolean {
    return Boolean(this.dataSource?.isInitialized);
  }

  async save(row: Login2faChallengeRow): Promise<void> {
    if (!this.initialized) return;
    await this.dataSource!.query(
      `INSERT INTO login_2fa_challenges
         (challenge_id, code_hash, salt, user_id, phone, tenant_id, role, attempts, expires_at)
       VALUES ($1, $2, $3, $4::uuid, $5, $6::uuid, $7, $8, to_timestamp($9 / 1000.0))
       ON CONFLICT (challenge_id) DO UPDATE
         SET code_hash = EXCLUDED.code_hash,
             salt = EXCLUDED.salt,
             attempts = EXCLUDED.attempts,
             expires_at = EXCLUDED.expires_at`,
      [
        row.challengeId,
        row.codeHash,
        row.salt,
        row.userId,
        row.phone,
        row.tenantId,
        row.role,
        row.attempts,
        row.expiresAt
      ]
    );
  }

  async find(challengeId: string): Promise<Login2faChallengeRow | null> {
    if (!this.initialized) return null;
    const raw: {
      challenge_id: string;
      code_hash: string;
      salt: string;
      user_id: string;
      phone: string;
      tenant_id: string;
      role: string;
      attempts: number;
      expires_at: Date | string;
    }[] = await this.dataSource!.query(
      `SELECT challenge_id::text AS challenge_id, code_hash, salt,
              user_id::text AS user_id, phone, tenant_id::text AS tenant_id,
              role, attempts, expires_at
         FROM login_2fa_challenges
        WHERE challenge_id = $1`,
      [challengeId]
    );
    const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
    const row = rows?.[0];
    if (!row) return null;
    return {
      challengeId: row.challenge_id,
      codeHash: row.code_hash,
      salt: row.salt,
      userId: row.user_id,
      phone: row.phone,
      tenantId: row.tenant_id,
      role: row.role,
      attempts: Number(row.attempts),
      expiresAt: new Date(row.expires_at).getTime()
    };
  }

  async incrementAttempts(challengeId: string): Promise<void> {
    if (!this.initialized) return;
    await this.dataSource!.query(
      'UPDATE login_2fa_challenges SET attempts = attempts + 1 WHERE challenge_id = $1',
      [challengeId]
    );
  }

  async delete(challengeId: string): Promise<void> {
    if (!this.initialized) return;
    await this.dataSource!.query('DELETE FROM login_2fa_challenges WHERE challenge_id = $1', [challengeId]);
  }
}
