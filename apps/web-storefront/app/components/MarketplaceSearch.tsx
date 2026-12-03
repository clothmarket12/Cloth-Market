'use client';

import LocaleLink from '@/app/components/LocaleLink';
import Notice from '@/app/components/Notice';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE, formatPaisa, isTimeoutError, timeoutSignal } from '@/lib/api';
import { Ltr, useI18n } from '@/lib/i18n';
import { localizeHref } from '@/lib/locale-href';
import { marketplaceQueryString, parseMarketplaceParams } from '@/lib/marketplace-params';
import { MarketplaceResult, normalizeMarketplaceResults } from '@/lib/marketplace-search';
import CardImage from './CardImage';

export default function MarketplaceSearch() {
  const { t, lang } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  // SYS5-WEB-008: q is initialized only from the URL searchParams effect below
  // (the URL is authoritative); the old initialQuery prop was never passed.
  const [q, setQ] = useState('');
  const [city, setCity] = useState('');
  const [maxPricePaisa, setMaxPricePaisa] = useState<number | null>(null);
  const [results, setResults] = useState<MarketplaceResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const abortRef = useRef<AbortController | null>(null);

  // PERF-022: every input is an argument, so the callback is memoized on [t]
  // only (t is a useCallback in lib/i18n, referentially stable). The URL
  // effect below therefore fires once per searchParams (or locale) change,
  // and each request aborts its predecessor so a slow response can never
  // overwrite a newer one.
  const search = useCallback(
    async (queryText: string, cityText: string, priceCap: number | null) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      setError('');
      try {
        // FR-MKT-003 / F-027: city filter runs in SQL on the API; validate response status and Array shape.
        // PERF-022: max_price is a server-side SQL predicate (migration 060).
        const res = await fetch(
          API_BASE +
            '/marketplace/search?q=' +
            encodeURIComponent(queryText) +
            '&city=' +
            encodeURIComponent(cityText.trim()) +
            (priceCap && priceCap > 0 ? '&max_price=' + encodeURIComponent(String(priceCap)) : ''),
          // AUD-C1-019: 5s deadline composed with the supersede controller.
          { signal: timeoutSignal(controller.signal) }
        );
        if (!res.ok) {
          throw new Error(t('search.unavailable'));
        }
        const data: unknown = await res.json();
        // SYS4-WEB-001: coerce string price_paisa (bigint) to a Number so the
        // price renders instead of collapsing to 'Rs 0.00'.
        setResults(normalizeMarketplaceResults(data));
        setSearched(true);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return; // superseded
        setResults([]);
        setError(
          isTimeoutError(err)
            ? t('search.unavailable')
            : err instanceof Error
              ? err.message
              : t('search.failed')
        );
        setSearched(true);
      } finally {
        if (abortRef.current === controller) setBusy(false);
      }
    },
    [t]
  );

  // Abort the in-flight request on unmount.
  useEffect(() => () => abortRef.current?.abort(), []);

  // F-027: React to URL searchParams changes when clicking homepage chips or bento links.
  useEffect(() => {
    const params = parseMarketplaceParams(searchParams);
    if (params.present) {
      setQ(params.q);
      setCity(params.city);
      setMaxPricePaisa(params.maxPricePaisa);
      void search(params.q, params.city, params.maxPricePaisa);
      return;
    }
    // AUD-C4-018: the URL is authoritative. Reaching a parameter-less URL
    // (browser Back from /en?q=Lawn to /en, locale switch) must clear the
    // previous search state instead of leaving stale inputs/results on screen.
    // Safe on first mount: initial state is already empty.
    abortRef.current?.abort();
    setQ('');
    setCity('');
    setMaxPricePaisa(null);
    setResults([]);
    setSearched(false);
    setBusy(false);
    setError('');
  }, [searchParams, search]);

  // SYS2-SF-002: the URL is authoritative in BOTH directions. A manual submit
  // mirrors the executed q/city/max_price back with router.replace so reload,
  // Back/Forward and a shared link reproduce the results actually shown. When
  // the URL already matches, run the request directly (no navigation).
  const applySearch = useCallback(
    (queryText: string, cityText: string, priceCap: number | null) => {
      const nextQs = marketplaceQueryString({
        q: queryText,
        city: cityText,
        maxPricePaisa: priceCap
      });
      const nextHref = localizeHref(lang, nextQs ? '/?' + nextQs : '/');
      const currentQs = searchParams.toString();
      const currentHref = localizeHref(lang, currentQs ? '/?' + currentQs : '/');
      if (nextHref === currentHref) {
        void search(queryText.trim(), cityText.trim(), priceCap);
        return;
      }
      // The searchParams effect runs the request once the URL updates.
      router.replace(nextHref, { scroll: false });
    },
    [lang, router, search, searchParams]
  );

  // SYS2-SF-002: clear an active cap from the URL (and therefore the results)
  // using the URL's own q/city, so unsubmitted typing is not executed.
  const clearPriceCap = useCallback(() => {
    const params = parseMarketplaceParams(searchParams);
    const nextQs = marketplaceQueryString({
      q: params.q,
      city: params.city,
      maxPricePaisa: null
    });
    router.replace(localizeHref(lang, nextQs ? '/?' + nextQs : '/'), { scroll: false });
  }, [lang, router, searchParams]);

  return (
    <div>
      <form
        className="search-row"
        onSubmit={(e) => {
          e.preventDefault();
          // SYS-SF-005: pass the URL-parsed max_price through (null when
          // absent) instead of dropping the active cap on a manual search.
          // SYS2-SF-002: and mirror the executed query back into the URL.
          applySearch(q, city, maxPricePaisa);
        }}
      >
        <input
          aria-label={t('search.aria')}
          placeholder={t('search.placeholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <input
          aria-label={t('search.cityAria')}
          placeholder={t('search.cityPlaceholder')}
          value={city}
          onChange={(e) => setCity(e.target.value)}
        />
        <button type="submit" className="btn" disabled={busy}>
          {busy ? t('search.searching') : t('search.submit')}
        </button>
      </form>
      {/* SYS2-SF-002: make an active price cap visible and removable — the
          results and the URL must not be filtered by an invisible constraint. */}
      {maxPricePaisa !== null && maxPricePaisa > 0 && (
        <div className="row" style={{ marginTop: 10, gap: 8, alignItems: 'center' }}>
          <span className="badge info">
            {t('search.priceCap', { price: formatPaisa(maxPricePaisa) })}
          </span>
          <button type="button" className="btn small ghost" onClick={clearPriceCap}>
            {t('search.removeCap')}
          </button>
        </div>
      )}
      {error && (
        <Notice
          kind="warn"
          role="alert"
          style={{ marginTop: 14, alignItems: 'center', justifyContent: 'space-between' }}
        >
          <span>{error}</span>
          <button type="button" className="btn small ghost" onClick={() => applySearch(q, city, maxPricePaisa)}>
            {t('common.retry')}
          </button>
        </Notice>
      )}
      {searched && !error && (
        <>
          {/* SYS-UX-010: give the result grid an h2 so card h3s do not skip a level. */}
          <h2 style={{ margin: '18px 0 4px' }}>{t('search.results')}</h2>
          <div className="grid" style={{ marginTop: 16 }}>
          {results.length === 0 && <p className="muted">{t('search.noResults')}</p>}
          {results.map((r) => {
            const imgKey = r.product_id + '-' + r.sku;
            return (
              <div className="card" key={imgKey}>
                {r.image && !brokenImages[imgKey] ? (
                  <div className="card-img-box">
                    <CardImage
                      src={r.image}
                      alt={r.product_name}
                      onBroken={() => setBrokenImages((prev) => ({ ...prev, [imgKey]: true }))}
                    />
                  </div>
                ) : (
                  <div className="ph">{r.sku}</div>
                )}
                <h3>{r.product_name}</h3>
                <span className="price">
                  <Ltr>{formatPaisa(r.price_paisa)}</Ltr>
                </span>
                <span className="muted">
                  {r.sku} · {r.shop_name}
                  {r.city ? ' · ' + r.city : ''}
                </span>
                {/* cms-007: deep link to the dedicated product page URL. */}
                <LocaleLink className="btn" href={'/s/' + encodeURIComponent(r.shop_slug) + '/p/' + encodeURIComponent(r.product_id)}>
                  {t('search.viewOn', { name: r.shop_name })}
                </LocaleLink>
              </div>
            );
          })}
          </div>
        </>
      )}
    </div>
  );
}
