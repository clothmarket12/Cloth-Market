import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Manrope, Noto_Naskh_Arabic, Outfit } from 'next/font/google';
import { I18nProvider } from '@/lib/i18n';
import './globals.css';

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

// E16 limitation: metadata stays static English. The runtime language switch
// (I18nProvider) cannot update server-rendered <title>/<meta> without a
// dynamic route; localization of metadata is out of scope for this increment.
export const metadata: Metadata = {
  title: 'ClothMarket — Pakistan neighbourhood fashion & boutiques online',
  description: 'Shop lawn, kameez, shalwar, and everyday wear from verified Pakistani boutiques with cash on delivery, live tracking, and 7-day shop-verified returns.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      dir="ltr"
      className={outfit.variable + ' ' + manrope.variable + ' ' + notoNaskh.variable}
    >
      <body>
        <I18nProvider>{children}</I18nProvider>
      </body>
    </html>
  );
}
