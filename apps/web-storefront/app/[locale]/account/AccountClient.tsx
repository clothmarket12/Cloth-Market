'use client';

import LocaleLink from '@/app/components/LocaleLink';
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
          <LocaleLink href="/">{t('nav.shops')}</LocaleLink>
          <LocaleLink href="/track">{t('nav.trackOrder')}</LocaleLink>
          <LangToggle />
        </nav>
      </header>
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <AccountForm />
      </Suspense>
    </main>
  );
}
