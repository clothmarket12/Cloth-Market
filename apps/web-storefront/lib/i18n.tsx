'use client';

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { usePathname } from 'next/navigation';
import { en } from './i18n/en';
import { ur } from './i18n/ur';

export type Messages = Record<string, string>;
export type Lang = 'en' | 'ur';

const STORAGE_KEY = 'cm-lang';
const dictionaries: Record<Lang, Messages> = { en, ur };

type T = (key: string, vars?: Record<string, string | number>) => string;

interface I18nContextValue {
  t: T;
  lang: Lang;
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  initialLang = 'en'
}: {
  children: ReactNode;
  initialLang?: Lang;
}) {
  // Start from the server-rendered locale (matches the server <html lang>) to
  // avoid a hydration mismatch; resolve the persisted choice / browser
  // language after hydration only on legacy unprefixed URLs.
  const [lang, setLangState] = useState<Lang>(initialLang);
  const pathname = usePathname();

  useEffect(() => {
    // cms-020: locale URLs are authoritative — skip the client preference
    // fallback so localStorage/navigator cannot override the URL locale.
    if (/^\/(en|ur)(?=\/|$)/.test(pathname)) return;
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === 'en' || stored === 'ur') {
        setLangState(stored);
        return;
      }
    } catch {
      // localStorage unavailable — fall through to browser language
    }
    if (typeof navigator !== 'undefined' && /^ur\b/i.test(navigator.language ?? '')) {
      setLangState('ur');
    }
  }, [pathname]);

  // cms-020: keep state in sync with the URL locale across back/forward nav
  // (layouts preserve client state across param-only navigation, so without
  // this /ur -> browser back -> /en would leave Urdu UI on an /en URL).
  useEffect(() => {
    const m = /^\/(en|ur)(?=\/|$)/.exec(pathname);
    if (m) setLangState(m[1] as Lang);
  }, [pathname]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // non-fatal: language resets to default on next visit
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = lang === 'ur' ? 'rtl' : 'ltr';
  }, [lang]);

  const t = useCallback<T>(
    (key, vars) => {
      // `?.` guards against an unknown runtime lang (e.g. a garbage [locale]
      // segment that reached the client before the layout's notFound()).
      const template = dictionaries[lang]?.[key] ?? dictionaries.en[key] ?? key;
      if (!vars) return template;
      return template.replace(/\{(\w+)\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
      );
    },
    [lang]
  );

  const value = useMemo(() => ({ t, lang, setLang }), [t, lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}

/** Bidirectional-isolated LTR span — use for prices, SKUs and numbers in RTL copy. */
export function Ltr({ children }: { children: ReactNode }) {
  return <bdi dir="ltr">{children}</bdi>;
}

// SYS5-WEB-007: localized label for a dynamic 'status.' key with an
// unknown-status fallback (never the literal key).
export { statusLabel } from './status-label';
export type { StatusT } from './status-label';
