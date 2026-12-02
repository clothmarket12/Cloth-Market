// AUD-C3-025: decimal-string → integer hundredths conversion must avoid
// binary-float drift. SYS3-XSYS-003: a third decimal digit is rejected (not
// silently rounded) to match mobile's parsePaisaFromDecimalString.
import { describe, expect, it } from 'vitest';
import { toHundredths } from './decimal';

describe('toHundredths (AUD-C3-025)', () => {
  it('rejects three-decimal inputs instead of rounding them to a different paisa than mobile', () => {
    // 1.005 * 100 === 100.49999999999999 in float; mobile rejects >2 decimals,
    // so the dashboard must too — the surfaces stay identical for the input.
    expect(Number.isNaN(toHundredths('1.005'))).toBe(true);
    expect(Number.isNaN(toHundredths('2.675'))).toBe(true);
    expect(Number.isNaN(toHundredths('1.015'))).toBe(true);
    expect(Number.isNaN(toHundredths('1.235'))).toBe(true);
  });

  it('converts exact two-decimal and whole values without drift', () => {
    expect(toHundredths('4990')).toBe(499000);
    expect(toHundredths('1.5')).toBe(150);
    expect(toHundredths('0.1')).toBe(10);
    expect(toHundredths('0')).toBe(0);
    expect(toHundredths('.05')).toBe(5);
  });

  it('returns NaN for non-decimal text so callers surface a validation error', () => {
    expect(Number.isNaN(toHundredths(''))).toBe(true);
    expect(Number.isNaN(toHundredths('.'))).toBe(true);
    expect(Number.isNaN(toHundredths('abc'))).toBe(true);
    expect(Number.isNaN(toHundredths('-1'))).toBe(true);
    expect(Number.isNaN(toHundredths('1,000'))).toBe(true);
    expect(Number.isNaN(toHundredths('1e3'))).toBe(true);
  });
});
