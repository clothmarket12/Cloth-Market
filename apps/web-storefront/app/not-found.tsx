'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';

export default function NotFound() {
  const { t } = useI18n();
  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>{t('notFound.title')}</h1>
      <p className="muted">{t('notFound.body')}</p>
      <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
        <Link className="btn" href="/">
          {t('nav.browseShops')}
        </Link>
        <Link className="btn ghost" href="/track">
          {t('notFound.track')}
        </Link>
      </div>
    </main>
  );
}
