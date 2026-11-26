// Out-of-band platform admin provisioning (DB-001). Admins are NEVER seeded
// by migrations; an operator runs this script explicitly:
//
//   PLATFORM_ADMIN_PHONES='+923001234567' pnpm --filter @clothmarket/api admin:provision
//
// For each phone it ensures an active platform admin (is_platform_admin =
// true, status = 'active') and, when the account has no ACTIVE TOTP secret
// yet, writes a fresh pending_totp_secret (forced enrollment): the admin
// scans the printed otpauth URL and presents a code at first login, which
// confirms the enrollment (auth.controller verify gate). Re-running never
// rotates an ENROLLED (active) secret, but DOES re-issue a fresh pending
// secret whenever the active secret is missing (a lost one-time secret is
// therefore always recoverable - never a dead end), and re-activates a
// blocked row (the documented recovery path for the legacy 023 seed).

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { Client } from 'pg';
import { normalizePhone } from '@clothmarket/shared';
import { TotpService } from '../src/modules/auth/totp.service';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

interface AdminRow {
  id: string;
  totp_secret: string | null;
  pending_totp_secret: string | null;
  is_platform_admin: boolean;
  status: string;
}

async function main(): Promise<void> {
  const phones = (process.env.PLATFORM_ADMIN_PHONES ?? '')
    .split(',')
    .map((s) => normalizePhone(s.trim()))
    .filter(Boolean);
  if (phones.length === 0) {
    console.error('Nothing to provision. Set PLATFORM_ADMIN_PHONES="+923001234567,..." and re-run.');
    process.exit(1);
  }

  const connectionString =
    process.env.PG_SUPER_URL ??
    process.env.DATABASE_URL ??
    'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
  const client = new Client({ connectionString });
  await client.connect();
  const totp = new TotpService();
  try {
    for (const phone of phones) {
      const found = await client.query<AdminRow>(
        `SELECT id::text AS id, totp_secret, pending_totp_secret,
                COALESCE(is_platform_admin, false) AS is_platform_admin,
                COALESCE(status::text, 'active') AS status
           FROM users
          WHERE phone = $1 OR normalize_pk_phone(phone) = $1
          ORDER BY created_at ASC
          LIMIT 1`,
        [phone]
      );

      if (found.rows.length === 0) {
        const secret = totp.generateSecret();
        await client.query(
          `INSERT INTO users (id, phone, name, status, is_platform_admin, pending_totp_secret)
           VALUES (gen_random_uuid(), $1, 'Platform Admin', 'active', true, $2)`,
          [phone, secret]
        );
        console.log(phone + ': provisioned as platform admin. ONE-TIME enrollment secret:');
        console.log('  secret:  ' + secret);
        console.log('  otpauth: ' + totp.otpauthUrl(secret, phone));
        console.log('  At first login, after the OTP, enter the current 6-digit code from the authenticator app.');
        continue;
      }

      const row = found.rows[0];
      if (row.is_platform_admin && row.totp_secret) {
        console.log(phone + ': already a platform admin with TOTP ENROLLED (active secret set) - no new secret issued, no changes made.');
        continue;
      }

      // Not enrolled (or not yet an admin): issue a fresh pending secret and
      // (re)activate. pending is overwritten whenever the active secret is
      // missing, and the 036 CHECK is satisfied because the same statement
      // sets pending + is_platform_admin together. When an active secret
      // exists but the row is not an admin, the new secret is NOT stored, so
      // nothing is printed for it.
      const secret = totp.generateSecret();
      const storesPending = !row.totp_secret;
      await client.query(
        `UPDATE users
            SET is_platform_admin = true,
                status = 'active'::user_status,
                name = 'Platform Admin',
                pending_totp_secret = CASE WHEN totp_secret IS NULL THEN $2 ELSE pending_totp_secret END,
                updated_at = now()
          WHERE id = $1::uuid`,
        [row.id, secret]
      );
      if (row.status === 'blocked') {
        console.log(phone + ': re-activated a blocked account and re-provisioned it as platform admin.');
      }
      if (storesPending) {
        console.log(phone + ': provisioned as platform admin. ONE-TIME enrollment secret:');
        console.log('  secret:  ' + secret);
        console.log('  otpauth: ' + totp.otpauthUrl(secret, phone));
        console.log('  At first login, after the OTP, enter the current 6-digit code from the authenticator app.');
      } else {
        console.log(phone + ': active TOTP secret already present; promoted to platform admin (no new secret issued).');
      }
    }
  } finally {
    await client.end();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
