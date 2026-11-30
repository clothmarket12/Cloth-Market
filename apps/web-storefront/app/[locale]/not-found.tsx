'use client';

import LocaleLink from '@/app/components/LocaleLink';
import { useI18n } from '@/lib/i18n';

export default function NotFound() {
  const { t } = useI18n();
  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>{t('notFound.title')}</h1>
      <p className="muted">{t('notFound.body')}</p>
      <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
        <LocaleLink className="btn" href="/">
          {t('nav.browseShops')}
        </LocaleLink>
        <LocaleLink className="btn ghost" href="/track">
          {t('notFound.track')}
        </LocaleLink>
      </div>
    </main>
  );
}
