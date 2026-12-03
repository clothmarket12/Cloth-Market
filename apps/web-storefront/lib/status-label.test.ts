import { describe, expect, it } from 'vitest';
import { statusLabel, StatusT } from './status-label';
import { en } from './i18n/en';

// A t() shaped like lib/i18n's (dictionary lookup with raw-key fallback and
// {placeholder} interpolation) so the tests cover the real resolution chain.
const makeT = (dict: Record<string, string>): StatusT => (key, vars) => {
  const template = dict[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  );
};

describe('statusLabel (SYS5-WEB-007)', () => {
  it('resolves a known status through the dictionary', () => {
    expect(statusLabel(makeT(en), 'delivered')).toBe('Delivered');
    expect(statusLabel(makeT(en), 'pending')).toBe('Pending');
  });

  it('falls back to status.unknown for an unknown status instead of the raw key', () => {
    const label = statusLabel(makeT(en), 'made_up_status');
    expect(label).toBe(en['status.unknown']);
    expect(label).not.toContain('status.');
  });

  it('shows the raw value only as a last resort when the fallback key is missing', () => {
    const withoutFallback = { ...en };
    delete withoutFallback['status.unknown'];
    expect(statusLabel(makeT(withoutFallback), 'made_up_status')).toBe('made_up_status');
  });
});
