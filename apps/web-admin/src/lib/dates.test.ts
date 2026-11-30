// ADM-004 / UX-004: audit-log date filters must select the PKT calendar day,
// not the UTC day (which silently loses the first 5 hours of the PKT day and
// adds 5 hours of the next one).
import { describe, expect, it } from 'vitest';
import { dateInputToPktIso } from './dates';

describe('dateInputToPktIso (ADM-004)', () => {
  it('starts at PKT midnight = 19:00Z on the previous UTC day', () => {
    expect(dateInputToPktIso('2026-11-30', false)).toBe('2026-11-29T19:00:00.000Z');
  });

  it('ends at PKT 23:59:59.999 = 18:59:59.999Z the same UTC day', () => {
    expect(dateInputToPktIso('2026-11-30', true)).toBe('2026-11-30T18:59:59.999Z');
  });

  it('a PKT 02:00 audit entry on the selected day is inside the window', () => {
    // PKT 2026-11-30 02:00 = 2026-11-29T21:00Z.
    const from = dateInputToPktIso('2026-11-30', false)!;
    const to = dateInputToPktIso('2026-11-30', true)!;
    expect('2026-11-29T21:00:00.000Z' >= from).toBe(true);
    expect('2026-11-29T21:00:00.000Z' <= to).toBe(true);
  });

  it('a PKT 03:00 audit entry on the NEXT day is outside the window', () => {
    // PKT 2026-12-01 03:00 = 2026-11-30T22:00Z (the old UTC-end bug included it).
    const to = dateInputToPktIso('2026-11-30', true)!;
    expect('2026-11-30T22:00:00.000Z' <= to).toBe(false);
  });

  it('returns null for blank or unparseable input and passes timestamps through', () => {
    expect(dateInputToPktIso('', false)).toBeNull();
    expect(dateInputToPktIso('   ', true)).toBeNull();
    expect(dateInputToPktIso('not-a-date', false)).toBeNull();
    expect(dateInputToPktIso('2026-11-30T10:00:00.000Z', false)).toBe('2026-11-30T10:00:00.000Z');
  });
});
