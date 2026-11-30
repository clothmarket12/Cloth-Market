import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addToCart, clearCart, loadCart, saveCart, updateCartQty } from './cart';

// Mirror lib/cart.ts exactly: KEY + ':' + (slug || 'default').
const KEY = 'clothmarket-cart';
const keyFor = (slug: string) => KEY + ':' + (slug || 'default');

interface FakeStorage {
  map: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function makeStorage(): FakeStorage {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key)
  };
}

let storage: FakeStorage;

const line = (overrides: Partial<Parameters<typeof addToCart>[0]> = {}) => ({
  variantId: 'v1',
  sku: 'SKU-1',
  name: 'Kurta',
  qty: 1,
  unitPricePaisa: 100000,
  ...overrides
});

describe('cart (cms-019)', () => {
  beforeEach(() => {
    storage = makeStorage();
    // environment is 'node' (vitest.config.ts) — stub both globals: cart.ts
    // reads the bare `localStorage` identifier and guards on `window`.
    vi.stubGlobal('window', { localStorage: storage });
    vi.stubGlobal('localStorage', storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loadCart returns [] when there is no window (SSR-safe no-op)', () => {
    vi.unstubAllGlobals();
    expect(loadCart('shop-a')).toEqual([]);
    expect(loadCart()).toEqual([]);
  });

  it('saveCart is a no-op without window (SSR-safe no-op)', () => {
    vi.unstubAllGlobals();
    expect(() =>
      saveCart([{ variantId: 'v1', sku: 'S', name: 'N', qty: 1, unitPricePaisa: 100 }], 'shop-a')
    ).not.toThrow();
  });

  it('addToCart stores a new line and caps its qty at maxStock', () => {
    addToCart(line({ qty: 9, maxStock: 5 }), 'shop-a');
    expect(loadCart('shop-a')).toEqual([
      expect.objectContaining({ variantId: 'v1', qty: 5, maxStock: 5 })
    ]);
  });

  it('addToCart merges quantities for the same variant and caps at maxStock', () => {
    addToCart(line({ qty: 2, maxStock: 3 }), 'shop-a');
    addToCart(line({ qty: 2, maxStock: 3 }), 'shop-a');
    const cart = loadCart('shop-a');
    expect(cart).toHaveLength(1);
    expect(cart[0].qty).toBe(3);
  });

  it('addToCart refreshes maxStock from the newest line and caps the merged qty', () => {
    addToCart(line({ qty: 2, maxStock: 3 }), 'shop-a');
    addToCart(line({ qty: 2, maxStock: 10 }), 'shop-a');
    const cart = loadCart('shop-a');
    expect(cart).toHaveLength(1);
    expect(cart[0].maxStock).toBe(10);
    // 2 + 2 merged, capped at the refreshed maxStock of 10 -> 4.
    expect(cart[0].qty).toBe(4);
  });

  it('keeps per-shop carts isolated via slug cache keys', () => {
    addToCart(line(), 'shop-a');
    addToCart(line({ variantId: 'v2' }), 'shop-b');
    expect(loadCart('shop-a').map((l) => l.variantId)).toEqual(['v1']);
    expect(loadCart('shop-b').map((l) => l.variantId)).toEqual(['v2']);
    expect(storage.map.has(keyFor('shop-a'))).toBe(true);
    expect(storage.map.has(keyFor('shop-b'))).toBe(true);
  });

  it('uses the default cache key for an empty slug', () => {
    addToCart(line(), '');
    expect(storage.map.has(keyFor(''))).toBe(true);
    expect(storage.map.has(KEY + ':default')).toBe(true);
    expect(loadCart('')).toHaveLength(1);
  });

  it('updateCartQty(0) removes the line and persists the removal', () => {
    addToCart(line(), 'shop-a');
    addToCart(line({ variantId: 'v2' }), 'shop-a');
    const next = updateCartQty('v1', 0, 'shop-a');
    expect(next.map((l) => l.variantId)).toEqual(['v2']);
    expect(loadCart('shop-a').map((l) => l.variantId)).toEqual(['v2']);
  });

  it('updateCartQty caps at maxStock otherwise', () => {
    addToCart(line({ maxStock: 5 }), 'shop-a');
    const next = updateCartQty('v1', 99, 'shop-a');
    expect(next[0].qty).toBe(5);
    expect(loadCart('shop-a')[0].qty).toBe(5);
  });

  it('loadCart returns [] on corrupt JSON', () => {
    storage.setItem(keyFor('shop-a'), '{not json');
    expect(loadCart('shop-a')).toEqual([]);
  });

  it('clearCart removes only the given shop key', () => {
    addToCart(line(), 'shop-a');
    addToCart(line({ variantId: 'v2' }), 'shop-b');
    clearCart('shop-a');
    expect(loadCart('shop-a')).toEqual([]);
    expect(loadCart('shop-b')).toHaveLength(1);
  });

  // AUD-C2-018: write paths must not throw when storage is blocked/quota-exceeded.
  it('saveCart returns true on success and false when setItem throws', () => {
    const lines = [line()];
    expect(saveCart(lines, 'shop-a')).toBe(true);
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(saveCart(lines, 'shop-a')).toBe(false);
  });

  it('addToCart swallows a storage write failure instead of throwing', () => {
    storage.setItem = () => {
      throw new Error('blocked by policy');
    };
    expect(() => addToCart(line(), 'shop-a')).not.toThrow();
  });

  it('updateCartQty swallows a write failure and still returns the next cart', () => {
    addToCart(line(), 'shop-a');
    storage.setItem = () => {
      throw new Error('blocked by policy');
    };
    const next = updateCartQty('v1', 2, 'shop-a');
    expect(next[0].qty).toBe(2);
  });

  it('clearCart returns true on success and false when removeItem throws', () => {
    expect(clearCart('shop-a')).toBe(true);
    storage.removeItem = () => {
      throw new Error('blocked by policy');
    };
    expect(() => clearCart('shop-a')).not.toThrow();
    expect(clearCart('shop-a')).toBe(false);
  });

  it('clearCart is a successful no-op without window (SSR-safe)', () => {
    vi.unstubAllGlobals();
    expect(clearCart('shop-a')).toBe(true);
  });
});
