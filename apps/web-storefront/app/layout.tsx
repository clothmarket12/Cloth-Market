import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Outfit, Manrope } from 'next/font/google';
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

export const metadata: Metadata = {
  title: 'ClothMarket — Pakistan neighbourhood fashion & boutiques online',
  description: 'Shop lawn, kameez, shalwar, and everyday wear from verified Pakistani boutiques with cash on delivery, live tracking, and 7-day shop-verified returns.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={outfit.variable + ' ' + manrope.variable}>
      <body>{children}</body>
    </html>
  );
}
