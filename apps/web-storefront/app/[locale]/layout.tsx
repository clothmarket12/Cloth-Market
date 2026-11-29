import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Manrope, Noto_Naskh_Arabic, Outfit } from 'next/font/google';
import { notFound } from 'next/navigation';
import { I18nProvider } from '@/lib/i18n';
import type { Lang } from '@/lib/i18n';
import { SITE_URL, t } from '@/lib/seo';
import '../globals.css';

const outfit = Outfit({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  variable: '--font-outfit',
  display: 'swap'
});

const manrope = Manrope({
  subsets: ['latin'],
  weight: ['400', '600', '700', '800'],
  variable: '--font-manrope',
  display: 'swap'
});

// E16: Urdu (RTL) typography — Noto Naskh Arabic applied when [lang='ur'].
const notoNaskh = Noto_Naskh_Arabic({
  subsets: ['arabic'],
  variable: '--font-noto-naskh-arabic',
  display: 'swap'
});

// cms-020: prerender both locales at build time; the [locale] layout is the
// root layout, so it owns <html> and derives lang/dir from the segment.
export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'ur' }];
}

// cms-006: localized <title>/description + OG/Twitter. The metadataBase lets
// Next resolve relative og:image URLs to absolute ones.
export async function generateMetadata({
  params
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const lang = locale as Lang;
  return {
    metadataBase: new URL(SITE_URL),
    title: { default: t(lang, 'meta.homeTitle'), template: '%s — ClothMarket' },
    description: t(lang, 'meta.homeDesc'),
    openGraph: {
      siteName: 'ClothMarket',
      type: 'website',
      title: t(lang, 'meta.homeTitle'),
      description: t(lang, 'meta.homeDesc'),
      images: [`${SITE_URL}/${lang}/opengraph-image`]
    },
    twitter: {
      card: 'summary_large_image',
      title: t(lang, 'meta.homeTitle'),
      description: t(lang, 'meta.homeDesc'),
      images: [`${SITE_URL}/${lang}/opengraph-image`]
    }
  };
}

export default async function LocaleLayout({
  children,
  params
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const lang = locale as Lang;
  // cms-020: only en/ur are real locales; a garbage segment (proxy bypassed)
  // must 404 rather than render <html lang="foo">.
  if (lang !== 'en' && lang !== 'ur') notFound();
  return (
    <html
      lang={lang}
      dir={lang === 'ur' ? 'rtl' : 'ltr'}
      className={outfit.variable + ' ' + manrope.variable + ' ' + notoNaskh.variable}
    >
      <body>
        <I18nProvider initialLang={lang}>{children}</I18nProvider>
      </body>
    </html>
  );
}
