'use client';

import LocaleLink from '@/app/components/LocaleLink';
import { useI18n } from '@/lib/i18n';
import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useI18n();

  // SYS5-WEB-004: the raw error message must not reach the DOM (it can leak
  // stack paths and internal details); log it for diagnosis and render only
  // the localized body copy.
  useEffect(() => {
    console.error('[storefront] uncaught render error:', error.message, error.digest ?? '');
  }, [error]);

  return (
    <main className="container" style={{ textAlign: 'center', paddingTop: 64 }}>
      <h1>{t('error.title')}</h1>
      <p className="muted">{t('error.body')}</p>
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
