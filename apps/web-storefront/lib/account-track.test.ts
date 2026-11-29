import { describe, expect, it } from 'vitest';
import { accountTrackHref } from './account-track';

describe('accountTrackHref (cms-018)', () => {
  it('builds a token link with slug and no phone', () => {
    const href = accountTrackHref({ number: 'ORD-1', trackingToken: 'a1b2c3' }, 'demo-shop');
    expect(href).toBe('/track?t=a1b2c3&slug=demo-shop');
    expect(href).not.toMatch(/phone=/);
  });

  it('builds a number link for a null token and no phone', () => {
    const href = accountTrackHref({ number: 'ORD-123', trackingToken: null }, 'demo-shop');
    expect(href).toBe('/track?number=ORD-123&slug=demo-shop');
    expect(href).not.toMatch(/phone=/);
  });

  it('treats an empty token as falsy (number branch)', () => {
    const href = accountTrackHref({ number: 'ORD-9', trackingToken: '' }, 'demo-shop');
    expect(href).toBe('/track?number=ORD-9&slug=demo-shop');
  });

  it('URL-encodes tokens and slugs with reserved characters', () => {
    const href = accountTrackHref({ number: 'ORD?&=/', trackingToken: 'tok+en/=' }, 's p&?');
    expect(href).toBe('/track?t=tok%2Ben%2F%3D&slug=s%20p%26%3F');
    expect(href).not.toContain('tok+en/=');
    expect(href).not.toContain('s p&?');
  });
});
