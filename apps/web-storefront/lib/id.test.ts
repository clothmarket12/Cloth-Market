import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomId } from './id';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// SYS3-WEB-003: the generator must not throw on a non-secure origin, where
// crypto.randomUUID is undefined but getRandomValues is still present.
describe('randomId (SYS3-WEB-003)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses crypto.randomUUID when available', () => {
    const fake = vi.fn(() => '11111111-2222-4333-8444-555555555555');
    vi.stubGlobal('crypto', { randomUUID: fake });
    expect(randomId()).toBe('11111111-2222-4333-8444-555555555555');
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it('falls back to a getRandomValues-based v4 UUID on non-secure origins', () => {
    const seeded = new Uint8Array([
      0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff
    ]);
    const getRandomValues = vi.fn((arr: Uint8Array) => {
      arr.set(seeded);
      return arr;
    });
    vi.stubGlobal('crypto', { getRandomValues });
    const id = randomId();
    expect(UUID_V4_RE.test(id)).toBe(true);
    // Version nibble is forced to 4, variant to 8-b regardless of seed.
    expect(id.slice(14, 15)).toBe('4');
    expect(['8', '9', 'a', 'b']).toContain(id.slice(19, 20));
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it('still returns a v4 UUID when Web Crypto is entirely absent', () => {
    vi.stubGlobal('crypto', undefined);
    expect(UUID_V4_RE.test(randomId())).toBe(true);
  });
});
