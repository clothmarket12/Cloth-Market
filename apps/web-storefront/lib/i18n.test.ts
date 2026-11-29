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
});
