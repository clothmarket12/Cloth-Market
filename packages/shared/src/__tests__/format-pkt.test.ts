import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PKT_OFFSET_MS,
  formatPaisa,
  formatPktDateTime,
  getPktDayRange,
  toPktDateKey,
} from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'golden-vectors.json'), 'utf8'),
) as {
  formatPaisa: Array<{ input: number; expected: string }>;
  pkt: Array<{ iso: string; expectedDateKey: string; expectedFormatted: string }>;
};

describe('formatPaisa & Asia/Karachi (PKT) helpers', () => {
  it('formats paisa identically to golden vectors', () => {
    for (const v of vectors.formatPaisa) {
      expect(formatPaisa(v.input)).toBe(v.expected);
    }
    expect(formatPaisa(Number.NaN)).toBe('Rs 0.00');
  });

  it('converts UTC timestamps to PKT date keys and formatted strings', () => {
    expect(PKT_OFFSET_MS).toBe(18_000_000);
    for (const v of vectors.pkt) {
      expect(toPktDateKey(v.iso)).toBe(v.expectedDateKey);
      expect(formatPktDateTime(v.iso)).toBe(v.expectedFormatted);
    }
    expect(formatPktDateTime('')).toBe('');
    expect(formatPktDateTime('not-a-date')).toBe('');
    expect(() => toPktDateKey('invalid')).toThrow('INVALID_DATE');
  });

  it('computes getPktDayRange across 00:00-05:00 PKT UTC boundary', () => {
    // 2026-11-21T20:30:00Z is 2026-11-22 01:30:00 PKT
    const now = new Date('2026-11-21T20:30:00.000Z');
    const { fromDate, toDate } = getPktDayRange(undefined, undefined, now);
    expect(fromDate.toISOString()).toBe('2026-11-21T19:00:00.000Z');
    expect(toDate.toISOString()).toBe('2026-11-21T20:30:00.000Z');
  });

  it('parses YYYY-MM-DD date-only bounds in PKT and rejects inverted/invalid ranges', () => {
    const { fromDate, toDate } = getPktDayRange('2026-11-22', '2026-11-22');
    expect(fromDate.toISOString()).toBe('2026-11-21T19:00:00.000Z');
    expect(toDate.toISOString()).toBe('2026-11-22T18:59:59.999Z');

    expect(() => getPktDayRange('2026-11-23', '2026-11-22')).toThrow('INVALID_DATE_RANGE');
    expect(() => getPktDayRange('2026-02-31', '2026-03-01')).toThrow('INVALID_DATE_RANGE');
    expect(() => getPktDayRange('bad-date', '2026-11-22')).toThrow('INVALID_DATE_RANGE');
  });

  it('parses naive ISO datetime strings without timezone designator explicitly in PKT (F-073-NAIVE-ISO)', () => {
    const { fromDate, toDate } = getPktDayRange('2026-11-21T00:00:00', '2026-11-21T23:59:59');
    expect(fromDate.toISOString()).toBe('2026-11-20T19:00:00.000Z');
    expect(toDate.toISOString()).toBe('2026-11-21T18:59:59.000Z');

    const spaceSep = getPktDayRange('2026-11-21 01:30', '2026-11-21 01:30:45.5');
    expect(spaceSep.fromDate.toISOString()).toBe('2026-11-20T20:30:00.000Z');
    expect(spaceSep.toDate.toISOString()).toBe('2026-11-20T20:30:45.500Z');

    // Explicit offset inputs continue to respect their declared offset
    const explicit = getPktDayRange('2026-11-21T00:00:00Z', '2026-11-21T23:59:59Z');
    expect(explicit.fromDate.toISOString()).toBe('2026-11-21T00:00:00.000Z');
    expect(explicit.toDate.toISOString()).toBe('2026-11-21T23:59:59.000Z');

    expect(() => getPktDayRange('2026-02-31T00:00:00', '2026-03-01T00:00:00')).toThrow(
      'INVALID_DATE_RANGE',
    );
    expect(() => getPktDayRange('2026-11-21T25:00:00', '2026-11-22T00:00:00')).toThrow(
      'INVALID_DATE_RANGE',
    );
  });
});
