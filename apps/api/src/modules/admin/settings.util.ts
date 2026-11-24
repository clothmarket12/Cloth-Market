// E14 platform settings: key validation + value masking.
// Raw setting values (e.g. SMS gateway credentials) must never leave the
// admin API or the audit log; responses expose only a masked preview.

export const PLATFORM_SETTING_KEY_RE = /^[a-z0-9._-]{1,64}$/;

export const MAX_SETTING_VALUE_LENGTH = 512;

const BULLET = '\u2022'; // '•'

// '' -> '(empty)'; 1..4 chars -> '••••'; otherwise '••••' + last 4 chars.
export function maskSecretValue(value: string): string {
  if (value.length === 0) return '(empty)';
  if (value.length <= 4) return BULLET.repeat(4);
  return BULLET.repeat(4) + value.slice(-4);
}

export function isValidSettingKey(key: unknown): key is string {
  return typeof key === 'string' && PLATFORM_SETTING_KEY_RE.test(key);
}
