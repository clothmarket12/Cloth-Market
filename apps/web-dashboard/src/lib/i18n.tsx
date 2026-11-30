import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { en } from './i18n/en';
import type { MessageKey } from './i18n/en';
import { ur } from './i18n/ur';
import { safeStorageGet } from './safeStorage';

/** Supported UI languages. */
export type Lang = 'en' | 'ur';
/** Flat `{key: template}` dictionary; templates may contain `{name}` vars. */
export type Messages = Record<string, string>;

const STORAGE_KEY = 'cm-lang';

const dictionaries: Record<Lang, Messages> = { en, ur };

function resolveInitialLang(): Lang {
  // AUD-C3-027: guarded read — blocked storage must not throw out of the
  // provider's useState initializer (which sits outside the ErrorBoundary).
  const stored = safeStorageGet(STORAGE_KEY);
  if (stored === 'en' || stored === 'ur') return stored;
  if (typeof navigator !== 'undefined' && navigator.language) {
    if (navigator.language.toLowerCase().startsWith('ur')) return 'ur';
  }
  return 'en';
}

type Translate = (key: MessageKey | (string & {}), vars?: Record<string, string | number>) => string;

interface I18nContextValue {
  /** Translate a key with optional `{name}` variable substitution. */
  t: Translate;
  /** Active language. */
  lang: Lang;
  /** Switch language; persists to localStorage immediately. */
  setLang: (next: Lang) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(resolveInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr';
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable (private mode) — language still applies for this session.
    }
  }, []);

  const t = useCallback<Translate>(
    (key, vars) => {
      // `en` is a literal-keyed const; index it through the flat Messages map
      // so strict mode accepts the (MessageKey | string) lookup.
      const template = dictionaries[lang][key] ?? (en as Messages)[key] ?? key;
      if (!vars) return template;
      let out = template;
      for (const [name, value] of Object.entries(vars)) {
        out = out.split('{' + name + '}').join(String(value));
      }
      return out;
    },
    [lang]
  );

  const value = useMemo<I18nContextValue>(() => ({ t, lang, setLang }), [t, lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

// The cross-app i18n contract requires both the provider and the hook to live in this
// module, which is the one accepted exception to fast-refresh-only-component exports.
// oxlint-disable-next-line react/only-export-components
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n() must be used inside <I18nProvider>.');
  }
  return ctx;
}
