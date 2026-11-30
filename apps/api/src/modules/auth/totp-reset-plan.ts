// AUD-C4-029: pure, dependency-free decisions for the out-of-band TOTP reset
// tool (scripts/admin.ts admin:reset-totp). Kept OUT of the script so the
// guard logic is importable by the unit suite without pulling in dotenv/pg or
// the script's process.exit side effects. The script maps a decision back to
// die()/proceed; the helpers below carry no I/O.
import { normalizePhone, PHONE_NORMALIZED_PATTERN } from '@clothmarket/shared';

export const RESET_TOTP_USAGE =
  'Usage: pnpm --filter @clothmarket/api admin:reset-totp --reset-totp <phone> --confirm';

/** Default audit actor label when the operator does not pass --operator. */
export const DEFAULT_RESET_OPERATOR = 'admin-tool';

export interface ResetTotpEnv {
  PG_SUPER_URL?: string;
}

export type ResetTotpDecision =
  | { ok: true; phone: string; superUrl: string }
  | { ok: false; message: string };

/**
 * Decide whether a reset-totp invocation may proceed. Guards, in the same
 * order the script historically applied them:
 *  1. a phone argument is present (and is not a stray flag) — usage error;
 *  2. --confirm is present — destructive reset acknowledgement;
 *  3. PG_SUPER_URL is set — NEVER fall back to the app's DATABASE_URL;
 *  4. the phone normalizes to a canonical mobile number.
 */
export function decideResetTotp(
  rawPhone: string | undefined,
  argv: readonly string[],
  env: ResetTotpEnv
): ResetTotpDecision {
  if (!rawPhone || rawPhone.startsWith('--')) {
    return { ok: false, message: RESET_TOTP_USAGE };
  }
  if (!argv.includes('--confirm')) {
    return {
      ok: false,
      message: 'Refusing to reset TOTP without --confirm (this clears the active factor).'
    };
  }
  if (!env.PG_SUPER_URL) {
    return {
      ok: false,
      message:
        'PG_SUPER_URL must be set to a superuser connection string for TOTP reset (DATABASE_URL is deliberately not used).'
    };
  }
  const phone = normalizePhone(rawPhone.trim());
  if (!phone || !PHONE_NORMALIZED_PATTERN.test(phone)) {
    return { ok: false, message: 'Invalid phone number: ' + rawPhone };
  }
  return { ok: true, phone, superUrl: env.PG_SUPER_URL };
}

/**
 * Audit actor label for the reset row. `--operator <name>` (when supplied)
 * records who ran the destructive reset; it is not a user id, so AuditService
 * would store it as actor_label with a NULL actor uuid. Defaults to
 * 'admin-tool' when omitted.
 */
export function resetOperatorLabel(argv: readonly string[]): string {
  const idx = argv.indexOf('--operator');
  const value = idx >= 0 ? argv[idx + 1] : undefined;
  if (!value || value.startsWith('--')) return DEFAULT_RESET_OPERATOR;
  return value.trim() || DEFAULT_RESET_OPERATOR;
}

/**
 * audit_log.before/after payloads for the reset. Never carries the actual
 * secret material - only whether a factor existed before and that a fresh
 * pending secret was issued. The operator label rides in `after.actor_label`
 * (audit_log.actor is a uuid column and the tool has no operator user).
 */
export function resetTotpAuditPayload(
  operator: string,
  hadActive: boolean,
  hadPending: boolean
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  return {
    before: { factor: 'totp', had_active: hadActive, had_pending: hadPending },
    after: { actor_label: operator, factor: 'totp', pending_issued: true }
  };
}
