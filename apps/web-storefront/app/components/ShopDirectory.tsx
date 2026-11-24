'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '@/lib/api';

interface Shop {
  slug: string;
  shop_name: string;
  city: string | null;
  product_count: string;
}

export default function ShopDirectory() {
  const searchParams = useSearchParams();
  const cityFilter = (searchParams.get('city') ?? '').trim().toLowerCase();
  const [shops, setShops] = useState<Shop[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadShops = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(API_BASE + '/marketplace/shops');
      if (!res.ok) throw new Error('Could not load shops');
      const data: unknown = await res.json();
      setShops(Array.isArray(data) ? (data as Shop[]) : []);
    } catch {
      setError('Could not load the shop directory right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShops();
  }, [loadShops]);

  const visibleShops = cityFilter
    ? shops.filter((s) => (s.city ?? '').toLowerCase() === cityFilter)
    : shops;

  return (
    <section>
      <div className="section-head">
        <h2>{cityFilter ? `Shops in ${searchParams.get('city')}` : 'Shops on ClothMarket'}</h2>
        {cityFilter && <Link href="/#shops">Show all cities</Link>}
      </div>
      {loading && <p className="muted">Loading shops…</p>}
      {error && (
        <div className="notice warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{error}</span>
          <button type="button" className="btn small ghost" onClick={() => void loadShops()}>
            Retry
          </button>
        </div>
      )}
      {!loading && !error && visibleShops.length === 0 && (
        <p className="muted">No shops found{cityFilter ? ` in ${searchParams.get('city')}` : ''}.</p>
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
              {s.city ? s.city + ' · ' : ''}{s.product_count} items
            </span>
            <Link className="btn" href={'/s/' + encodeURIComponent(s.slug)}>
              Browse shop
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
