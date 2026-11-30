// AUD-C3-025: decimal-string → integer hundredths conversion must round
// half-up at the third decimal without binary-float drift.
import { describe, expect, it } from 'vitest';
import { toHundredths } from './decimal';

describe('toHundredths (AUD-C3-025)', () => {
  it('rounds three-decimal inputs half-up instead of drifting down', () => {
    // 1.005 * 100 === 100.49999999999999 in float, so Math.round gives 100.
    expect(toHundredths('1.005')).toBe(101);
    expect(toHundredths('2.675')).toBe(268);
    expect(toHundredths('1.015')).toBe(102);
    expect(toHundredths('1.235')).toBe(124);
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
