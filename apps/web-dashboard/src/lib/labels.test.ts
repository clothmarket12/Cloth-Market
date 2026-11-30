// UX-012 guard: every raw API enum the dashboard renders has an EN and UR
// label, and unknown values fall back to the raw code (never a missing key).
import { describe, expect, it } from 'vitest';
import { en } from './i18n/en';
import { ur } from './i18n/ur';
import { paymentMethodLabel, roleLabel, sourceLabel, type Translator } from './labels';

function translator(lang: 'en' | 'ur'): Translator {
  const dict: Record<string, string> = lang === 'en' ? en : ur;
  return (key) => dict[key] ?? key;
}

const SOURCES = ['pos', 'storefront', 'marketplace'];
const METHODS = ['cash', 'card', 'jazzcash', 'easypaisa', 'cod'];
const ROLES = ['owner', 'manager', 'staff', 'admin', 'customer'];

describe('UX-012 enum labels', () => {
  it('has EN and UR keys for every source, payment method and role', () => {
    for (const lang of ['en', 'ur'] as const) {
      const t = translator(lang);
      for (const value of SOURCES) expect(sourceLabel(t, value), `${lang} source ${value}`).not.toBe(value);
      for (const value of METHODS) expect(paymentMethodLabel(t, value), `${lang} method ${value}`).not.toBe(value);
      for (const value of ROLES) expect(roleLabel(t, value), `${lang} role ${value}`).not.toBe(value);
    }
  });

  it('translates the same values differently in Urdu than their raw codes', () => {
    expect(sourceLabel(translator('ur'), 'storefront')).toBe('آن لائن اسٹور');
    expect(paymentMethodLabel(translator('ur'), 'cash')).toBe('نقد');
    expect(roleLabel(translator('ur'), 'manager')).toBe('مینیجر');
  });

  it('falls back to the raw value for an unknown enum and renders empty for blank', () => {
    const t = translator('en');
    expect(sourceLabel(t, 'kiosk')).toBe('kiosk');
    expect(paymentMethodLabel(t, 'crypto')).toBe('crypto');
    expect(roleLabel(t, 'auditor')).toBe('auditor');
    expect(sourceLabel(t, '')).toBe('');
    expect(roleLabel(t, null)).toBe('');
  });
});
