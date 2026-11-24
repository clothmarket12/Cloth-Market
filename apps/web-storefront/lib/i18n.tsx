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

export function I18nProvider({ children }: { children: ReactNode }) {
  // Always start from 'en' (matches the server render); resolve the persisted
  // choice / browser language after hydration to avoid a hydration mismatch.
  const [lang, setLangState] = useState<Lang>('en');

  useEffect(() => {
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
  }, []);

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
      const template = dictionaries[lang][key] ?? dictionaries.en[key] ?? key;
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
