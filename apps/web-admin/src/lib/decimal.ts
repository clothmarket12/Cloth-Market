// AUD-C2-027: decimal-safe string → integer conversions for the plan editor.
// The plan form takes rupees and percent as text; the API stores paisa and
// basis points. Multiplying the parsed float by 100 drifts in binary floating
// point (1.005 * 100 === 100.49999999999999, so Math.round yields 100 instead
// of the half-up 101), silently under-storing a three-decimal input by one
// unit. Parsing the decimal string directly avoids the float multiply.

/**
 * Convert a non-negative decimal string (rupees or percent) to an integer
 * number of hundredths (paisa or basis points), rounding half-up at the third
 * decimal place. Returns NaN for text that is not a plain non-negative decimal
 * so callers can surface a validation error instead of sending garbage.
 *
 * Examples: '1.005' → 101, '1.015' → 102, '4990' → 499000, '0.1' → 10.
 */
export function toHundredths(input: string): number {
  const text = input.trim();
  // A plain decimal: optional integer part, optional fraction. Rejects signs,
  // exponents, commas, and stray characters (those arrive as typed text).
  if (!/^\d*(?:\.\d*)?$/.test(text) || text === '' || text === '.') return NaN;
  const [whole, fraction = ''] = text.split('.');
  // Keep three fraction digits: two are the stored hundredths, the third
  // drives half-up rounding.
  const padded = (fraction + '000').slice(0, 3);
  const scaled = Number(whole || '0') * 1000 + Number(padded);
  if (!Number.isSafeInteger(scaled)) return NaN;
  return Math.floor((scaled + 5) / 10);
}
