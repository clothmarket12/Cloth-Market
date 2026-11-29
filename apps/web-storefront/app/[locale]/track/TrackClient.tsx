'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import LangToggle from '../../components/LangToggle';
import { useI18n } from '@/lib/i18n';
import TrackForm from './TrackForm';

export default function TrackClient() {
  const { t } = useI18n();
  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> ClothMarket</span>
        <nav className="links">
          <Link href="/">{t('nav.shops')}</Link>
          <Link href="/account">{t('nav.account')}</Link>
          <LangToggle />
        </nav>
      </header>
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <TrackForm />
      </Suspense>
    </main>
  );
}
