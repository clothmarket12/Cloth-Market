'use client';

import { useI18n } from '@/lib/i18n';

/**
 * Small accessible EN/اردو pill shown in page headers.
 * Shows the language you switch TO: "اردو" in English mode, "EN" in Urdu mode.
 */
export default function LangToggle() {
  const { t, lang, setLang } = useI18n();
  return (
    <button
      type="button"
      className="lang-toggle"
      aria-label={t('lang.label')}
      title={t('lang.label')}
      onClick={() => setLang(lang === 'en' ? 'ur' : 'en')}
    >
      {lang === 'en' ? 'اردو' : 'EN'}
    </button>
  );
}
