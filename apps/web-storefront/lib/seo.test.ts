import { afterEach, describe, expect, it, vi } from 'vitest';
import { alternatesFor, SITE_URL, t } from './seo';

describe('lib/seo (cms-006 / cms-020)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('alternatesFor builds canonical + absolute hreflang en/ur + x-default (SYS-SF-002)', () => {
    expect(alternatesFor('en', '/s/demo')).toEqual({
      canonical: '/en/s/demo',
      // Next drops relative alternates.languages entries; each must be absolute.
      languages: {
        en: `${SITE_URL}/en/s/demo`,
        ur: `${SITE_URL}/ur/s/demo`,
        'x-default': `${SITE_URL}/en/s/demo`
      }
    });
  });

  it('alternatesFor handles the empty home path', () => {
    expect(alternatesFor('ur', '').canonical).toBe('/ur');
    expect(alternatesFor('ur', '').languages.en).toBe(`${SITE_URL}/en`);
    expect(alternatesFor('ur', '').languages.ur).toBe(`${SITE_URL}/ur`);
    expect(alternatesFor('ur', '').languages['x-default']).toBe(`${SITE_URL}/en`);
  });

  it('emits only absolute URLs in languages so Next renders the link tags', () => {
    const { languages } = alternatesFor('en', '/track');
    for (const href of Object.values(languages)) {
      expect(() => new URL(href)).not.toThrow();
      expect(href.startsWith(SITE_URL)).toBe(true);
    }
  });

  it('t resolves the locale dict, then falls back to English, then the raw key', () => {
    expect(t('en', 'meta.trackTitle')).toBe('Track your order');
    expect(t('ur', 'meta.trackTitle')).toBe('اپنا آرڈر ٹریک کریں');
    // A key present only in English falls back to English for Urdu.
    expect(t('ur', 'common.loading')).toBe('لوڈ ہو رہا ہے…');
    expect(t('en', 'common.loading')).toBe('Loading…');
    // A missing key returns the raw key for both locales.
    expect(t('ur', 'missing.key')).toBe('missing.key');
    expect(t('en', 'missing.key')).toBe('missing.key');
  });

  it('SITE_URL defaults to https://clothmarket.pk', () => {
    expect(SITE_URL).toBe('https://clothmarket.pk');
  });

  it('tolerates an invalid NEXT_PUBLIC_SITE_URL without throwing', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'not a url');
    vi.resetModules();
    const { SITE_URL: resolved } = await import('./seo');
    expect(resolved).toBe('https://clothmarket.pk');
  });

  it('strips a trailing slash so robots/sitemap reuse the normalized base (AUD-C1-025)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com/');
    vi.resetModules();
    const { SITE_URL: resolved } = await import('./seo');
    expect(resolved).toBe('https://shop.example.com');
    // The URL join used by robots.ts/sitemap.ts must not double the slash.
    expect(`${resolved}/sitemap.xml`).toBe('https://shop.example.com/sitemap.xml');
    expect(`${resolved}/en`).toBe('https://shop.example.com/en');
  });
});
