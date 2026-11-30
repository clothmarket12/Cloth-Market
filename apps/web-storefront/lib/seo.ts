// Server-safe SEO helpers shared by the [locale] pages. Imported by Server
// Components only; the en/ur value imports are plain objects with no
// client-only dependencies, so this module is also safe to unit-test in node.
import type { Lang, Messages } from './i18n';
import { en } from './i18n/en';
import { ur } from './i18n/ur';

// cms-006: tolerate an unset or invalid NEXT_PUBLIC_SITE_URL without 500ing.
function resolveSiteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  try {
    return new URL(raw || 'https://clothmarket.pk').toString().replace(/\/$/, '');
  } catch {
    return 'https://clothmarket.pk';
  }
}

export const SITE_URL = resolveSiteUrl();

const dicts: Record<Lang, Messages> = { en, ur };

// cms-020: safe lookup — an unknown locale (e.g. a garbage [locale] segment
// when the proxy is bypassed) falls back to English, then to the raw key,
// never a TypeError.
export function t(locale: Lang, key: string): string {
  return dicts[locale]?.[key] ?? dicts.en[key] ?? key;
}

// cms-006 + cms-020: canonical + hreflang en/ur + x-default. `path` is '' or
// starts with '/'.
// SYS-SF-002: Next only emits alternates.languages entries when the URL is
// absolute — relative ones were silently dropped from every rendered page.
// Canonical may stay relative (resolved via metadataBase), but each language
// alternate must carry the SITE_URL prefix.
export function alternatesFor(locale: Lang, path: string) {
  return {
    canonical: `/${locale}${path}`,
    languages: {
      en: `${SITE_URL}/en${path}`,
      ur: `${SITE_URL}/ur${path}`,
      'x-default': `${SITE_URL}/en${path}`
    }
  };
}

export const NOINDEX = { index: false, follow: true } as const;
