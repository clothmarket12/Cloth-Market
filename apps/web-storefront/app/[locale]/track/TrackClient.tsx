'use client';

import LocaleLink from '@/app/components/LocaleLink';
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
          <LocaleLink href="/">{t('nav.shops')}</LocaleLink>
          <LocaleLink href="/account">{t('nav.account')}</LocaleLink>
          <LangToggle />
        </nav>
      </header>
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <TrackForm />
      </Suspense>
    </main>
  );
}
