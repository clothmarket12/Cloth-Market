import { describe, expect, it } from 'vitest';
import { readCspDirective } from './csp-report';

// AUD-C1-021: the collector must never echo document/blocked URLs into logs.
describe('csp report parsing (AUD-C1-021)', () => {
  it('reads the report-uri (legacy) wire format', () => {
    const raw = JSON.stringify({
      'csp-report': {
        'document-uri': 'https://shop.example.com/checkout?phone=03001234567',
        'blocked-uri': 'https://evil.example/x.js',
        'effective-directive': 'script-src',
        'violated-directive': "script-src 'self' 'unsafe-inline'"
      }
    });
    expect(readCspDirective(raw)).toBe('script-src');
  });

  it('reads the report-to (CSP3) array wire format', () => {
    const raw = JSON.stringify([
      {
        type: 'csp-violation',
        url: 'https://shop.example.com/track?t=secret',
        body: { effectiveDirective: 'img-src', blockedURL: 'https://evil.example/p.jpg' }
      }
    ]);
    expect(readCspDirective(raw)).toBe('img-src');
  });

  it('rejects malformed or unrecognised payloads', () => {
    expect(readCspDirective('not json')).toBeNull();
    expect(readCspDirective('{}')).toBeNull();
    expect(readCspDirective(JSON.stringify({ 'csp-report': { 'effective-directive': '<script>' } }))).toBeNull();
    expect(readCspDirective(JSON.stringify([{ body: {} }]))).toBeNull();
    expect(readCspDirective(JSON.stringify(null))).toBeNull();
  });
});
