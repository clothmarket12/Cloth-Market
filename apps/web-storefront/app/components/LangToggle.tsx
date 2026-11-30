'use client';

import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { localeSwitchHref } from '@/lib/locale-href';

/**
 * Small accessible EN/اردو pill shown in page headers.
 * Shows the language you switch TO: "اردو" in English mode, "EN" in Urdu mode.
 */
export default function LangToggle() {
  const { t, lang } = useI18n();
  const router = useRouter();

  const switchLang = () => {
    const next = lang === 'en' ? 'ur' : 'en';
    // cms-020: navigate to the other locale URL instead of only toggling
    // state. Read the browser URL in the click handler (the ShopBrowser
    // pattern) — useSearchParams/usePathname would suspend during prerender.
    // AUD-C4-017: keep the fragment as well as path/query — anchors such as
    // #shops and #about must survive the EN/UR switch.
    router.push(
      localeSwitchHref(next, window.location.pathname, window.location.search, window.location.hash)
    );
  };

  return (
    <button
      type="button"
      className="lang-toggle"
      aria-label={t('lang.label')}
      title={t('lang.label')}
      onClick={switchLang}
    >
      {lang === 'en' ? 'اردو' : 'EN'}
    </button>
  );
}
