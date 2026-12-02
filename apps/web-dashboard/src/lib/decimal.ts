// AUD-C3-025: decimal-safe string → integer conversions for money/percent
// form inputs. Ported from apps/web-admin/src/lib/decimal.ts (AUD-C2-027).
// Multiplying a parsed float by 100 drifts in binary floating point
// (1.005 * 100 === 100.49999999999999, so Math.round yields 100 instead of the
// half-up 101), silently under-storing a three-decimal input by one paisa.
// Parsing the decimal string directly avoids the float multiply.

/**
 * Convert a non-negative decimal string (rupees or percent) to an integer
 * number of hundredths (paisa or basis points). Returns NaN for text that is
 * not a plain non-negative decimal with at most two fraction digits, so
 * callers can surface a validation error instead of sending garbage.
 *
 * SYS3-XSYS-003: a third decimal digit is REJECTED (not silently rounded).
 * Mobile's money parser (parsePaisaFromDecimalString) accepts at most two
 * decimal digits and returns null for more, so the dashboard rejects the same
 * input the mobile app would — the two surfaces no longer round the same
 * rupee input to different paisa values.
 *
 * Examples: '4990' → 499000, '0.1' → 10, '1.5' → 150, '1.005' → NaN.
 */
export function toHundredths(input: string): number {
  const text = input.trim();
  // A plain decimal: optional integer part, optional fraction of one or two
  // digits. Rejects signs, exponents, commas, stray characters, and any third
  // decimal digit (those arrive as typed text and surface as a validation
  // error).
  if (!/^\d*(?:\.\d{0,2})?$/.test(text) || text === '' || text === '.') return NaN;
  const [whole, fraction = ''] = text.split('.');
  const scaled = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(scaled)) return NaN;
  return scaled;
}
