import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as shared from '../index.js';
import {
  DIRECT_ORDER_TRANSITIONS,
  ORDER_TRANSITIONS,
  OUTBOX_STATUSES,
  ROLE_NAMES,
  SHIPMENT_STATUSES,
  isValidPkPhone,
  normalizePhone,
  PHONE_PATTERN,
  PHONE_NORMALIZED_PATTERN,
} from '../index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'golden-vectors.json'), 'utf8'),
) as {
  normalizePhone: Array<{ input: string; expected: string }>;
  directOrderTransitions: Record<string, string[]>;
};

describe('contracts & enums', () => {
  it('aligns SHIPMENT_STATUSES with PostgreSQL shipment_status enum', () => {
    expect(SHIPMENT_STATUSES).toEqual([
      'booked',
      'in_transit',
      'delivered',
      'undelivered',
      'picked_up',
    ]);
  });

  it('includes manager in ROLE_NAMES (F-054)', () => {
    expect(ROLE_NAMES).toEqual(['owner', 'manager', 'staff', 'admin', 'customer']);
  });

  it('aligns OUTBOX_STATUSES with migration 019 (F-035)', () => {
    expect(OUTBOX_STATUSES).toEqual(['pending', 'processing', 'done', 'failed']);
    expect(OUTBOX_STATUSES).not.toContain('dead');
    expect(OUTBOX_STATUSES).not.toContain('published');
  });

  it('removes shipped from DIRECT_ORDER_TRANSITIONS.processing (F-053)', () => {
    expect(ORDER_TRANSITIONS.processing).toContain('shipped');
    expect(DIRECT_ORDER_TRANSITIONS.processing).toEqual(['cancelled']);
    expect(DIRECT_ORDER_TRANSITIONS.shipped).toEqual(['cancelled']);
    expect(DIRECT_ORDER_TRANSITIONS.delivered).toEqual([]);
  });

  it('pins DIRECT_ORDER_TRANSITIONS to the golden vector (ARCH-012)', () => {
    expect(DIRECT_ORDER_TRANSITIONS).toEqual(vectors.directOrderTransitions);
  });

  it('removes legacy dead runtime exports (F-055)', () => {
    expect('INVOICE_NUMBER_PREFIX' in shared).toBe(false);
    expect('CREDIT_NOTE_PREFIX' in shared).toBe(false);
  });

  it('normalizes phone numbers matching golden vectors', () => {
    for (const v of vectors.normalizePhone) {
      expect(normalizePhone(v.input)).toBe(v.expected);
    }
    expect(normalizePhone(null)).toBe('');
    expect(normalizePhone(undefined)).toBe('');
  });

  it('validates Pakistani mobile numbers with isValidPkPhone', () => {
    expect(isValidPkPhone('+92 300-1234567')).toBe(true);
    expect(isValidPkPhone('03001234567')).toBe(true);
    expect(isValidPkPhone('+447700900077')).toBe(false);
    expect(isValidPkPhone('')).toBe(false);
    expect(isValidPkPhone('abc03001234567xyz')).toBe(false);
    expect(normalizePhone('abc03001234567xyz')).toBe('abc03001234567xyz');
    expect(normalizePhone('+44 7700 900077')).toBe('+447700900077');
  });

  it('gates raw and normalized phones with the shared patterns (ARCH-013)', () => {
    for (const ok of ['03001234567', '+92 300-1234567', '0092 300 1234567', '0300 1234567', '+447700900077']) {
      expect(PHONE_PATTERN.test(ok)).toBe(true);
    }
    for (const bad of ['123', 'abc', '03001234567 03001234567 0']) {
      expect(PHONE_PATTERN.test(bad)).toBe(false);
    }
    expect(PHONE_NORMALIZED_PATTERN.test(normalizePhone('+92 300-1234567'))).toBe(true);
    expect(PHONE_NORMALIZED_PATTERN.test(normalizePhone('0092 300 1234567'))).toBe(true);
    expect(PHONE_NORMALIZED_PATTERN.test(normalizePhone('03001234567'))).toBe(true);
    expect(PHONE_NORMALIZED_PATTERN.test(normalizePhone('0300 1234567'))).toBe(true);
    expect(PHONE_NORMALIZED_PATTERN.test(normalizePhone('0300 123 456'))).toBe(false);
  });
});
