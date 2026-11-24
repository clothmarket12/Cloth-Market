'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { API_BASE, formatPaisa } from '@/lib/api';
import { Ltr, useI18n } from '@/lib/i18n';

interface Result {
  product_id: string;
  product_name: string;
  sku: string;
  price_paisa: number;
  shop_slug: string;
  shop_name: string;
  city: string | null;
  image: string | null;
}

export default function MarketplaceSearch({ initialQuery = '' }: { initialQuery?: string }) {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const [q, setQ] = useState(initialQuery);
  const [city, setCity] = useState('');
  const [maxPricePaisa, setMaxPricePaisa] = useState<number | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const search = useCallback(
    async (overrideQuery?: string, overrideCity?: string, overrideMaxPrice?: number | null) => {
      const queryText = overrideQuery !== undefined ? overrideQuery : q;
      const cityText = overrideCity !== undefined ? overrideCity : city;
      const priceCap = overrideMaxPrice !== undefined ? overrideMaxPrice : maxPricePaisa;
      setBusy(true);
      setError('');
      try {
        // FR-MKT-003 / F-027: city filter runs in SQL on the API; validate response status and Array shape.
        const res = await fetch(
          API_BASE +
            '/marketplace/search?q=' +
            encodeURIComponent(queryText) +
            '&city=' +
            encodeURIComponent(cityText.trim())
        );
        if (!res.ok) {
          throw new Error(t('search.unavailable'));
        }
        const data: unknown = await res.json();
        const rows = Array.isArray(data) ? (data as Result[]) : [];
        const filtered =
          priceCap && priceCap > 0 ? rows.filter((r) => Number(r.price_paisa) <= priceCap) : rows;
        setResults(filtered);
        setSearched(true);
      } catch (err) {
        setResults([]);
        setError(err instanceof Error ? err.message : t('search.failed'));
        setSearched(true);
      } finally {
        setBusy(false);
      }
    },
    [q, city, maxPricePaisa, t]
  );

  // F-027: React to URL searchParams changes when clicking homepage chips or bento links.
  useEffect(() => {
    const urlQ = searchParams.get('q') ?? '';
    const urlCity = searchParams.get('city') ?? '';
    const urlMaxPrice = Number(searchParams.get('max_price') ?? 0) || null;
    if (urlQ || urlCity || urlMaxPrice) {
      setQ(urlQ);
      setCity(urlCity);
      setMaxPricePaisa(urlMaxPrice);
      void search(urlQ, urlCity, urlMaxPrice);
    }
  }, [searchParams, search]);

  return (
    <div>
      <form
        className="search-row"
        onSubmit={(e) => {
          e.preventDefault();
          setMaxPricePaisa(null);
          void search(q, city, null);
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
      {error && (
        <div className="notice warn" style={{ marginTop: 14, alignItems: 'center', justifyContent: 'space-between' }}>
          <span>{error}</span>
          <button type="button" className="btn small ghost" onClick={() => void search()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {searched && !error && (
        <div className="grid" style={{ marginTop: 16 }}>
          {results.length === 0 && <p className="muted">{t('search.noResults')}</p>}
          {results.map((r) => {
            const imgKey = r.product_id + '-' + r.sku;
            return (
              <div className="card" key={imgKey}>
                {r.image && !brokenImages[imgKey] ? (
                  <img
                    className="card-img"
                    src={r.image}
                    alt={r.product_name}
                    loading="lazy"
                    decoding="async"
                    onError={() => setBrokenImages((prev) => ({ ...prev, [imgKey]: true }))}
                  />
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
                {/* FR-MKT-003: deep link to the product on the source shop. */}
                <Link className="btn" href={'/s/' + encodeURIComponent(r.shop_slug) + '?product=' + encodeURIComponent(r.product_id)}>
                  {t('search.viewOn', { name: r.shop_name })}
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
