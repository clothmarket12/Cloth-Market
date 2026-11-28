import { describe, expect, it } from 'vitest';
import { formatPaisa } from './api';

// cs-04: dashboard surface must expose the shared formatter contract —
// sign before "Rs", manual grouping, non-finite guard.
describe('formatPaisa (shared cs-04 contract)', () => {
  it('places the sign before Rs and groups thousands', () => {
    expect(formatPaisa(-150050)).toBe('-Rs 1,500.50');
    expect(formatPaisa(123456789)).toBe('Rs 1,234,567.89');
  });
  it('guards non-finite input as Rs 0.00', () => {
    expect(formatPaisa(Number.NaN)).toBe('Rs 0.00');
    expect(formatPaisa(Number.POSITIVE_INFINITY)).toBe('Rs 0.00');
  });
});
