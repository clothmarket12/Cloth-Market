import { describe, expect, it } from 'vitest';
import { isTenantSlug, resolveTenantSlug } from './account-tenant';

const shops = [
  { slug: 'lahore-threads', shop_name: 'Lahore Threads' },
  { slug: 'karachi-kurta', shop_name: 'Karachi Kurta' }
];

// SYS2-SF-003: the OTP flow must never authenticate against a tenant that is
// not in the live shop list (the old default was the suspended 'demo-shop').
describe('resolveTenantSlug (SYS2-SF-003)', () => {
  it('forces an explicit choice when several shops exist and nothing is selected', () => {
    expect(resolveTenantSlug('', shops)).toBe('');
  });

  it('drops a remembered slug that is no longer in the live list', () => {
    expect(resolveTenantSlug('demo-shop', shops)).toBe('');
  });

  it('keeps a remembered slug that is still a real shop', () => {
    expect(resolveTenantSlug('karachi-kurta', shops)).toBe('karachi-kurta');
  });

  it('auto-selects when exactly one shop exists', () => {
    expect(resolveTenantSlug('', [shops[0]])).toBe('lahore-threads');
    expect(resolveTenantSlug('demo-shop', [shops[0]])).toBe('lahore-threads');
  });

  it('keeps a remembered slug while the list has not loaded (fallback path)', () => {
    expect(resolveTenantSlug('lahore-threads', [])).toBe('lahore-threads');
  });

  it('trims whitespace', () => {
    expect(resolveTenantSlug('  lahore-threads  ', shops)).toBe('lahore-threads');
    expect(resolveTenantSlug('   ', shops)).toBe('');
  });
});

describe('isTenantSlug (SYS2-SF-003)', () => {
  it('accepts the generated lowercase kebab-case shape', () => {
    expect(isTenantSlug('lahore-threads')).toBe(true);
    expect(isTenantSlug('shop2')).toBe(true);
    expect(isTenantSlug('  lahore-threads ')).toBe(true);
  });

  it('rejects empty or malformed slugs', () => {
    expect(isTenantSlug('')).toBe(false);
    expect(isTenantSlug('   ')).toBe(false);
    expect(isTenantSlug('Lahore Threads')).toBe(false);
    expect(isTenantSlug('lahore_threads')).toBe(false);
    expect(isTenantSlug('demo.shop')).toBe(false);
  });
});
