'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import LangToggle from '../../components/LangToggle';
import { useI18n } from '@/lib/i18n';
import AccountForm from './AccountForm';

export default function AccountClient() {
  const { t } = useI18n();
  return (
    <main className="container">
      <header className="header">
        <span className="brand"><span className="mark">C</span> ClothMarket</span>
        <nav className="links">
          <Link href="/">{t('nav.shops')}</Link>
          <Link href="/track">{t('nav.trackOrder')}</Link>
          <LangToggle />
        </nav>
      </header>
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <AccountForm />
      </Suspense>
    </main>
  );
}
