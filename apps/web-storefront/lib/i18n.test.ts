import { describe, expect, it } from 'vitest';
import { en } from './i18n/en';
import { ur } from './i18n/ur';

const TOKEN_RE = /\{(\w+)\}/g;
const tokens = (value: string): string[] => (value.match(TOKEN_RE) ?? []).sort();

// cms-019: en/ur parity gate — the dictionaries are the storefront's contract
// with translators; any key or {placeholder} drift must fail the build.
describe('en/ur dictionary parity (cms-019)', () => {
  it('key sets are identical (parity gate)', () => {
    expect(Object.keys(en)).toEqual(Object.keys(ur));
  });

  it('every value is a non-empty string in both locales', () => {
    for (const key of Object.keys(en)) {
      expect(typeof en[key]).toBe('string');
      expect(en[key].trim().length).toBeGreaterThan(0);
    }
    for (const key of Object.keys(ur)) {
      expect(typeof ur[key]).toBe('string');
      expect(ur[key].trim().length).toBeGreaterThan(0);
    }
  });

  it('placeholder tokens ({count} etc.) match per key between locales', () => {
    for (const key of Object.keys(en)) {
      expect(tokens(ur[key])).toEqual(tokens(en[key]));
    }
  });

  // SYS3-XSYS-002: the admin dispute-refund path appends a 'dispute_refund'
  // timeline entry. It must resolve to a real label (not the raw token) on the
  // storefront track page, whose t() falls back to the raw key when missing.
  it('labels the dispute_refund timeline status in both locales', () => {
    expect(en['status.dispute_refund']).toBe('Dispute refund');
    expect(ur['status.dispute_refund']).toBe('تنازع ریفنڈ');
  });
});
