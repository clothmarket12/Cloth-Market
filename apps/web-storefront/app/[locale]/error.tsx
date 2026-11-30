'use client';

import LocaleLink from '@/app/components/LocaleLink';
import { useI18n } from '@/lib/i18n';

export default function GlobalError({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useI18n();
  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>{t('error.title')}</h1>
      <p className="muted">{error.message || t('error.body')}</p>
      <div className="row" style={{ justifyContent: 'center', marginTop: 18 }}>
        <button type="button" className="btn" onClick={() => reset()}>
          {t('common.tryAgain')}
        </button>
        <LocaleLink className="btn ghost" href="/">
          {t('error.back')}
        </LocaleLink>
      </div>
    </main>
  );
}
