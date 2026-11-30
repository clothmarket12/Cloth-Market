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
//
// AUD-C3-007 - lost/desynced authenticator recovery. C2-005 correctly made
// every re-enroll/promotion path require proof of the CURRENT factor, which
// removed the last self-service recovery path. This script is the documented
// out-of-band reset for ANY account (not just platform admins):
//
//   PG_SUPER_URL='postgres://super@db/clothmarket' \
//     pnpm --filter @clothmarket/api admin:reset-totp --reset-totp +923001234567 --confirm
//
// It clears totp_secret / pending_totp_secret / totp_last_step, revokes every
// live refresh session (AUD-C4-009) and writes a fresh one-time pending secret,
// printing it for the owner to relay. The user then completes login (SMS OTP)
// + /auth/2fa/verify with the pending code to activate it. Every reset also
// writes an audit_log row (action 'auth.2fa.reset'; AUD-C4-010) in the SAME
// transaction; pass --operator <name> to record who ran it (defaults to
// 'admin-tool'). PG_SUPER_URL is required (no DATABASE_URL fallback) and
// --confirm acknowledges the destructive reset. See docs/Deployment-Runbook.md.

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';
import { Client } from 'pg';
import { normalizePhone } from '@clothmarket/shared';
import { TotpService } from '../src/modules/auth/totp.service';
import { decideResetTotp, resetOperatorLabel, resetTotpAuditPayload } from '../src/modules/auth/totp-reset-plan';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

interface AdminRow {
  id: string;
  totp_secret: string | null;
  pending_totp_secret: string | null;
  is_platform_admin: boolean;
  status: string;
}

// AUD-C3-007: out-of-band TOTP reset for a lost/desynced authenticator.
// Destructive and superuser-only by design: requires PG_SUPER_URL (never the
// app's DATABASE_URL) and an explicit --confirm, then clears the active and
// pending secrets + replay step and issues a fresh one-time pending secret.
async function resetTotp(rawPhone: string | undefined, argv: string[]): Promise<void> {
  // AUD-C4-029: validation/guard decisions live in a pure, importable helper.
  const decision = decideResetTotp(rawPhone, argv, process.env);
  if (!decision.ok) {
    console.error(decision.message);
    process.exitCode = 1;
    return;
  }
  const { phone, superUrl } = decision;
  const operator = resetOperatorLabel(argv);
  const client = new Client({ connectionString: superUrl });
  await client.connect();
  const totp = new TotpService();
  try {
    // AUD-C4-009/010: the 2FA clear, session revocation and audit row commit
    // or roll back together.
    await client.query('BEGIN');
    try {
      const found = await client.query<{ id: string; hadActive: boolean; hadPending: boolean }>(
        `SELECT id::text AS id,
                (totp_secret IS NOT NULL) AS "hadActive",
                (pending_totp_secret IS NOT NULL) AS "hadPending"
           FROM users
          WHERE phone = $1 OR normalize_pk_phone(phone) = $1
          ORDER BY created_at ASC LIMIT 1`,
        [phone]
      );
      if (found.rows.length === 0) {
        await client.query('ROLLBACK');
        console.error(phone + ': no user found to reset.');
        process.exitCode = 1;
        return;
      }
      const { id, hadActive, hadPending } = found.rows[0];
      const secret = totp.generateSecret();
      await client.query(
        `UPDATE users
            SET totp_secret = NULL,
                pending_totp_secret = $2,
                totp_last_step = NULL,
                totp_reset_at = now(),
                updated_at = now()
          WHERE id = $1::uuid`,
        [id, secret]
      );
      // AUD-C4-009: reset is also the account-takeover recovery path. Revoke
      // every live refresh session so an attacker holding a stolen token loses
      // access, and cannot re-enroll over the operator-relayed pending secret.
      await client.query(
        'UPDATE refresh_sessions SET revoked_at = now() WHERE user_id = $1::uuid AND revoked_at IS NULL',
        [id]
      );
      // AUD-C4-010: leave a durable trail for the most security-sensitive 2FA
      // mutation. actor_label lives in `after` (audit_log.actor is a uuid);
      // the payload never carries secret material.
      const { before, after } = resetTotpAuditPayload(operator, hadActive, hadPending);
      await client.query(
        `INSERT INTO audit_log (actor, tenant_id, action, resource, before, after, reason)
         VALUES (NULL, NULL, 'auth.2fa.reset', $1, $2::jsonb, $3::jsonb, $4)`,
        ['user/' + id, JSON.stringify(before), JSON.stringify(after), 'out-of-band totp reset']
      );
      await client.query('COMMIT');
      console.log(phone + ': TOTP reset. ONE-TIME pending enrollment secret:');
      console.log('  secret:  ' + secret);
      console.log('  otpauth: ' + totp.otpauthUrl(secret, phone));
      console.log('  Relay it to the account holder through a verified channel; at next login they present its current 6-digit code to confirm (activates the factor).');
      console.log('  Live refresh sessions were revoked; the account holder (and any session holder) must sign in from scratch.');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const resetIdx = argv.indexOf('--reset-totp');
  if (resetIdx !== -1) {
    await resetTotp(argv[resetIdx + 1], argv);
    return;
  }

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
