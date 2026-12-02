// E14 platform settings: key validation + typed schema + value masking.
// Raw setting values (e.g. SMS gateway credentials) must never leave the
// admin API or the audit log; responses expose only a masked preview.
//
// adm-19 (6.48): platform_settings is a config-only KV store. Only keys with a
// real consumer are writable; FR-ADM-007 keys whose backend feature does not
// exist are declared reserved and writes are rejected (so the UI stops
// promising behavior that is not wired). Secret-shaped keys are rejected —
// credentials belong in environment variables / a secret manager, never in
// the database.

export const PLATFORM_SETTING_KEY_RE = /^[a-z0-9._-]{1,64}$/;

export const MAX_SETTING_VALUE_LENGTH = 512;

const BULLET = '•'; // '•'

// '' -> '(empty)'; 1..4 chars -> '••••'; otherwise '••••' + last 4 chars.
export function maskSecretValue(value: string): string {
  if (value.length === 0) return '(empty)';
  if (value.length <= 4) return BULLET.repeat(4);
  return BULLET.repeat(4) + value.slice(-4);
}

export function isValidSettingKey(key: unknown): key is string {
  return typeof key === 'string' && PLATFORM_SETTING_KEY_RE.test(key);
}

export type PlatformSettingType = 'boolean' | 'integer' | 'string' | 'enum';

export interface PlatformSettingDefinition {
  type: PlatformSettingType;
  /** Allowed values for `type: 'enum'`. */
  enum?: readonly string[];
  /** Integer bounds (inclusive). */
  min?: number;
  max?: number;
  /** Value used when the key is unset (or stored as the empty string). */
  default: string;
  /** The raw value is never returned by the API (typed controls write-only). */
  secret: boolean;
  /** Declared for documentation / future features; writes are rejected. */
  reserved?: boolean;
  /** Optional format check for string settings. */
  pattern?: RegExp;
  /** Human-readable purpose (rendered in the console). */
  doc: string;
}

// Writable keys have a real consumer today:
//   shop.auto_approve        -> AdminService.registerShop auto-approval
//   audit.retention_days     -> AdminService.runRetentionPass (prune_audit_log)
// sms.gateway_url is declared reserved (writes rejected): the notification
// worker reads the endpoint from environment variables (SMS_GATEWAY_URL /
// SMS_API_URL / SMS_WEBHOOK_URL), which take precedence over any stored value
// (SEC-011 single-source-of-truth), and nothing consumes a stored value.
// Reserved keys are documented but not wired: writing them would imply a
// feature that does not exist.
export const PLATFORM_SETTINGS_SCHEMA: Record<string, PlatformSettingDefinition> = {
  'shop.auto_approve': {
    type: 'boolean',
    default: 'false',
    secret: false,
    doc: 'Approve newly registered shops automatically instead of queueing them for review.'
  },
  'audit.retention_days': {
    type: 'integer',
    min: 30,
    max: 3650,
    default: '730',
    secret: false,
    doc: 'Audit-log retention window in days (default 730 = 2 years).'
  },
  'sms.gateway_url': {
    type: 'string',
    pattern: /^https?:\/\/\S+$/,
    default: '',
    secret: false,
    reserved: true,
    doc: 'Reserved: SMS gateway endpoint override (not wired; writes rejected). The notification worker reads SMS_GATEWAY_URL / SMS_API_URL / SMS_WEBHOOK_URL from the environment, which take precedence; nothing consumes a stored value.'
  },
  'gateway.mode': {
    type: 'enum',
    enum: ['sandbox', 'live'],
    default: 'sandbox',
    secret: false,
    reserved: true,
    doc: 'Reserved: payment gateway sandbox/live switch (no backend consumer yet).'
  },
  'pos.pin_threshold_paisa': {
    type: 'integer',
    min: 0,
    max: 100000000000,
    default: '0',
    secret: false,
    reserved: true,
    doc: 'Reserved: manager-PIN override threshold in paisa (no backend consumer yet).'
  },
  'announcement.text': {
    type: 'string',
    default: '',
    secret: false,
    reserved: true,
    doc: 'Reserved: platform-wide announcement banner (no backend consumer yet).'
  }
};

// Keys whose name implies a credential. Matches *_secret / *_api_key /
// *_token / *_password (any separator before the suffix).
export const SECRET_SETTING_KEY_RE = /(^|[._-])(secret|api_key|token|password)$/;

export const SETTING_IS_SECRET_MESSAGE =
  'Secrets must be stored in environment variables or a secret manager, never platform_settings.';

export interface PlatformSettingValidation {
  ok: boolean;
  code?: 'SETTING_IS_SECRET' | 'SETTING_UNKNOWN' | 'SETTING_RESERVED' | 'SETTING_INVALID_VALUE';
  message?: string;
  /** Normalized value to persist ('' means unset/reset to default). */
  value?: string;
}

/** True for a key that is declared, writable and not reserved. */
export function isWritablePlatformSetting(key: string): boolean {
  const def = PLATFORM_SETTINGS_SCHEMA[key];
  return Boolean(def) && !def.reserved;
}

/** Schema default for a key (undefined for unknown keys). */
export function platformSettingDefault(key: string): string | undefined {
  return PLATFORM_SETTINGS_SCHEMA[key]?.default;
}

/** Resolve the effective value: a non-empty stored value, else the schema default. */
export function resolvePlatformSettingValue(key: string, stored: string | null | undefined): string {
  if (typeof stored === 'string' && stored.length > 0) return stored;
  return PLATFORM_SETTINGS_SCHEMA[key]?.default ?? '';
}

// Validate a typed value before the upsert. An empty string is always allowed
// (it clears a setting and resolves back to the schema default) so the
// console's Clear action works for every writable key.
export function validatePlatformSetting(key: string, rawValue: string): PlatformSettingValidation {
  if (!isValidSettingKey(key)) {
    return { ok: false, code: 'SETTING_INVALID_VALUE', message: 'Invalid setting key: ' + key };
  }
  if (SECRET_SETTING_KEY_RE.test(key)) {
    return { ok: false, code: 'SETTING_IS_SECRET', message: SETTING_IS_SECRET_MESSAGE };
  }
  const def = PLATFORM_SETTINGS_SCHEMA[key];
  if (!def) {
    return {
      ok: false,
      code: 'SETTING_UNKNOWN',
      message: 'Unknown platform setting "' + key + '". Writable keys: ' + Object.keys(PLATFORM_SETTINGS_SCHEMA).join(', ') + '.'
    };
  }
  if (def.reserved) {
    return {
      ok: false,
      code: 'SETTING_RESERVED',
      message: '"' + key + '" is reserved for a future feature and cannot be set yet.'
    };
  }
  const value = rawValue.trim();
  return validatePlatformSettingValue(key, def, value);
}

/**
 * Type-level validation for a declared, non-reserved setting (split out so
 * every branch is unit-testable: the live schema currently has no writable
 * enum/string keys, but future writable keys must keep these rules covered).
 */
export function validatePlatformSettingValue(
  key: string,
  def: PlatformSettingDefinition,
  value: string
): PlatformSettingValidation {
  if (value.length > MAX_SETTING_VALUE_LENGTH) {
    return { ok: false, code: 'SETTING_INVALID_VALUE', message: 'Setting value must be ≤' + MAX_SETTING_VALUE_LENGTH + ' characters.' };
  }
  if (value === '') return { ok: true, value: '' };

  if (def.type === 'boolean') {
    const lower = value.toLowerCase();
    if (lower !== 'true' && lower !== 'false') {
      return { ok: false, code: 'SETTING_INVALID_VALUE', message: '"' + key + '" must be "true" or "false".' };
    }
    return { ok: true, value: lower };
  }

  if (def.type === 'integer') {
    if (!/^-?\d+$/.test(value)) {
      return { ok: false, code: 'SETTING_INVALID_VALUE', message: '"' + key + '" must be an integer.' };
    }
    const n = Number(value);
    if (def.min !== undefined && n < def.min) {
      return { ok: false, code: 'SETTING_INVALID_VALUE', message: '"' + key + '" must be ≥ ' + def.min + '.' };
    }
    if (def.max !== undefined && n > def.max) {
      return { ok: false, code: 'SETTING_INVALID_VALUE', message: '"' + key + '" must be ≤ ' + def.max + '.' };
    }
    return { ok: true, value: String(n) };
  }

  if (def.type === 'enum') {
    if (!def.enum || !def.enum.includes(value)) {
      return {
        ok: false,
        code: 'SETTING_INVALID_VALUE',
        message: '"' + key + '" must be one of: ' + (def.enum ?? []).join(', ') + '.'
      };
    }
    return { ok: true, value };
  }

  // string
  if (def.pattern && !def.pattern.test(value)) {
    return { ok: false, code: 'SETTING_INVALID_VALUE', message: '"' + key + '" has an invalid format.' };
  }
  return { ok: true, value };
}
