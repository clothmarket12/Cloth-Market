'use client';

import LocaleLink from '@/app/components/LocaleLink';
import { useCallback, useEffect, useState } from 'react';
import { API_BASE, timeoutSignal } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import type { ShopDirectoryShop } from '@/lib/server-catalog';

export default function ShopDirectory(props: {
  /** Server-seeded directory (SSR + revalidate=300); null when the server fetch failed. */
  shops: ShopDirectoryShop[] | null;
  /** Raw ?city= value resolved server-side so the first paint is filtered. */
  city: string;
}) {
  const { t } = useI18n();
  const cityFilter = props.city.trim().toLowerCase();
  const [shops, setShops] = useState<ShopDirectoryShop[]>(props.shops ?? []);
  const [loading, setLoading] = useState(props.shops === null);
  const [error, setError] = useState('');

  const loadShops = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(API_BASE + '/marketplace/shops', { signal: timeoutSignal() });
      if (!res.ok) throw new Error(t('dir.loadShops'));
      const data: unknown = await res.json();
      setShops(Array.isArray(data) ? (data as ShopDirectoryShop[]) : []);
    } catch {
      setError(t('dir.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  // Fetch on mount only when the server did not seed the directory
  // (API unreachable at render time); the error notice retry is unchanged.
  useEffect(() => {
    if (props.shops === null) void loadShops();
  }, [props.shops, loadShops]);

  const visibleShops = cityFilter
    ? shops.filter((s) => (s.city ?? '').toLowerCase() === cityFilter)
    : shops;

  return (
    <section>
      <div className="section-head">
        <h2>
          {cityFilter
            ? t('dir.shopsIn', { city: props.city })
            : t('dir.allShops')}
        </h2>
        {cityFilter && <LocaleLink href="/#shops">{t('dir.showAllCities')}</LocaleLink>}
      </div>
      {loading && <p className="muted">{t('home.loadingShops')}</p>}
      {error && (
        <div className="notice warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <button type="button" className="btn small ghost" onClick={() => void loadShops()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {!loading && !error && visibleShops.length === 0 && (
        <p className="muted">
          {t('dir.none')}
          {cityFilter ? t('dir.inCity', { city: props.city }) : ''}.
        </p>
      )}
      <div className="grid">
        {visibleShops.map((s) => (
          <div className="card" key={s.slug}>
            <span
              style={{
                width: 46,
                height: 46,
                borderRadius: 14,
                display: 'grid',
                placeItems: 'center',
                color: '#fff',
                fontFamily: 'var(--font-display)',
                fontWeight: 800,
                fontSize: 19,
                background: 'linear-gradient(135deg, var(--primary), #17a596)'
              }}
            >
              {(s.shop_name[0] ?? 'S').toUpperCase()}
            </span>
            <h3>{s.shop_name}</h3>
            <span className="muted">
              {s.city ? s.city + ' · ' : ''}
              {t('dir.items', { count: s.product_count })}
            </span>
            <LocaleLink className="btn" href={'/s/' + encodeURIComponent(s.slug)}>
              {t('dir.browse')}
            </LocaleLink>
          </div>
        ))}
      </div>
    </section>
  );
}
