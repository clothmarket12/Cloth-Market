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
  title: 'ClothMarket — local clothing, delivered',
  description: 'Demo customer storefront for the ClothMarket platform.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={outfit.variable + ' ' + manrope.variable}>
      <body>{children}</body>
    </html>
  );
}
